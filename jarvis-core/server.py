#!/usr/bin/env python3
"""JARVIS speech core.

A local WebSocket service for speech-to-text (faster-whisper) and
text-to-speech (Piper). It listens on 127.0.0.1 only.

Protocol (JSON):
  server -> {"type": "hello", ...}
  client -> {"id": "1", "type": "load", "model": "small"}
  server -> {"id": "1", "type": "ready", "model": "small"}
  client -> {"id": "2", "type": "transcribe", "audio": "<base64 int16>", "language": "auto"}
  server -> {"id": "2", "type": "transcript", "text": "...", "language": "fa", "duration": 2.4}

  client -> {"id": "3", "type": "tts-voices"}
  server -> {"id": "3", "type": "tts-voices", "voices": [...], "defaultVoice": "fa_IR-amir-medium"}
  client -> {"id": "s1", "type": "speak", "text": "...", "voice": "fa_IR-amir-medium", "rate": 1.0}
  server -> {"id": "s1", "type": "speech-start"}
  server -> {"id": "s1", "type": "audio", "wav": "<base64 wav>"}   (one per sentence chunk)
  server -> {"id": "s1", "type": "speech-end", "canceled": false}
  client -> {"type": "tts-stop", "id": "s1"}
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import logging
import os
import re
import signal
import sys
import threading
import time
import wave
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import numpy as np

try:
    from websockets.asyncio.server import serve
except ImportError:  # websockets < 13
    from websockets.server import serve

from faster_whisper import WhisperModel

MODEL_SIZES = ("tiny", "base", "small", "medium")
DEFAULT_MODEL = "medium"
MAX_MESSAGE_BYTES = 16 * 1024 * 1024
DEFAULT_VOICE = "fa_IR-amir-medium"

# A short Persian hint keeps Whisper in Persian and adds punctuation.
FA_INITIAL_PROMPT = (
    "این گفتار به زبان فارسی است. جارویس، دستیار صوتی فارسی. "
    "سوال و جواب کوتاه، روان و با علائم نگارشی."
)
VOICE_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main"

MESSAGES = {
    "model": "مدل صوتی روی این کامپیوتر آماده نیست. برای بار اول یک‌بار به اینترنت وصل شو تا دانلود شود.",
    "unsupported_model": "اندازه‌ی مدل صوتی پشتیبانی نمی‌شود.",
    "not_ready": "مدل صوتی هنوز آماده نیست. چند لحظه صبر کن.",
    "audio": "صدایی دریافت نشد. دوباره تلاش کن.",
    "no_speech": "صحبتی شنیده نشد. نزدیک‌تر به میکروفون و واضح‌تر بگو.",
    "inference": "تبدیل صدا به متن انجام نشد. دوباره تلاش کن.",
    "bad_request": "درخواست صوتی معتبر نبود.",
    "tts_missing": "موتور صدا نصب نیست. بسته‌ی piper-tts را در پایتون نصب کن.",
    "tts_failed": "ساخت صدا انجام نشد. صدای دیگری را امتحان کن.",
    "voice_missing": "صدای انتخاب‌شده نصب نیست. فایل‌های صدا را در پوشه‌ی صداها بگذار.",
    "empty_text": "متنی برای خواندن نیست.",
}

log = logging.getLogger("jarvis-core")


def wav_bytes(pcm: bytes, sample_rate: int, width: int = 2, channels: int = 1) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(channels)
        wav.setsampwidth(width)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm)
    return buffer.getvalue()


SENTENCE_SPLIT = re.compile(r"(?<=[.!?؟۔…])\s+|\n+")

CODE_BLOCK_RE = re.compile(r"```.*?```", re.S)
INLINE_CODE_RE = re.compile(r"`[^`]*`")
MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
MD_LINK_RE = re.compile(r"\[([^\]]*)\]\([^)]*\)")
URL_RE = re.compile(r"(?:https?://|www\.)\S+", re.I)
HTML_TAG_RE = re.compile(r"<[^>]{1,200}>")
PATH_RE = re.compile(r"\b[A-Za-z]:\\[^\s،؛]+|\b(?:/|~\\)[\w./\\-]+")
CODE_LINE_RE = re.compile(r"^\s*(?:\$|>|#!|\w+\s*=\s*[\[{(]|npm |pip |powershell|cmd\.exe)", re.M)
FOREIGN_SCRIPT_RE = re.compile(
    r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff\u0370-\u03ff"
    r"\u0590-\u05ff\u0900-\u097f\u0e00-\u0e7f\u1e00-\u1eff]+"
)
ARABIC_FIX = str.maketrans(
    {"\u064a": "\u06cc", "\u0643": "\u06a9", "\u0629": "\u0647", "\u06c0": "\u0647", "\u0623": "\u0627", "\u0625": "\u0627", "\u0624": "\u0648", "\u0671": "\u0627"}
)
DIACRITICS_RE = re.compile(r"[\u064b-\u065f\u0670]")
PERSIAN_LETTER_RE = re.compile(r"[\u0600-\u06FF]")
EMOJI_RE = re.compile(
    "["
    "\U0001F000-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0001F1E6-\U0001F1FF"
    "\u2190-\u21FF\u2B00-\u2BFF\uFE0F\u200D"
    "]"
)
TIME_RE = re.compile(r"(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)")
DATE_RE = re.compile(r"(?<!\d)(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?!\d)")
DECIMAL_RE = re.compile(r"(?<!\d)(\d{1,9})[.,٫](\d{1,4})(?!\d)")
PERCENT_RE = re.compile(r"(?<!\d)(\d{1,9})\s?٪|(?<!\d)(\d{1,9})\s?%")
NUMBER_RE = re.compile(r"(?<!\d)\d{1,12}(?!\d)")

FA_ONES = ["", "یک", "دو", "سه", "چهار", "پنج", "شش", "هفت", "هشت", "نه"]
FA_TEENS = [
    "ده",
    "یازده",
    "دوازده",
    "سیزده",
    "چهارده",
    "پانزده",
    "شانزده",
    "هفده",
    "هجده",
    "نوزده",
]
FA_TENS = ["", "", "بیست", "سی", "چهل", "پنجاه", "شصت", "هفتاد", "هشتاد", "نود"]
FA_HUNDREDS = [
    "",
    "صد",
    "دویست",
    "سیصد",
    "چهارصد",
    "پانصد",
    "ششصد",
    "هفتصد",
    "هشتصد",
    "نهصد",
]
FA_SCALES = ["", " هزار", " میلیون", " میلیارد", " هزار میلیارد"]
FA_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


def _three_digits(number: int) -> str:
    parts = []
    hundreds, rest = divmod(number, 100)
    if hundreds:
        parts.append(FA_HUNDREDS[hundreds])
    if 10 <= rest < 20:
        parts.append(FA_TEENS[rest - 10])
    else:
        tens, ones = divmod(rest, 10)
        if tens:
            parts.append(FA_TENS[tens])
        if ones:
            parts.append(FA_ONES[ones])
    return " و ".join(parts)


def fa_number(value: int) -> str:
    """Speak an integer the way a Persian speaker says it."""
    number = int(value)
    if number == 0:
        return "صفر"
    if number < 0:
        return "منفی " + fa_number(-number)
    groups = []
    index = 0
    while number > 0:
        number, remainder = divmod(number, 1000)
        if remainder:
            if remainder == 1 and index > 0:
                groups.append(FA_SCALES[index].strip())
            else:
                groups.append(_three_digits(remainder) + FA_SCALES[index])
        index += 1
    return " و ".join(reversed(groups))


def _time_words(match: re.Match) -> str:
    hour = int(match.group(1))
    minute = int(match.group(2))
    before = str(match.string)[max(0, match.start() - 8) : match.start()].rstrip()
    head = fa_number(hour) if before.endswith("ساعت") else f"ساعت {fa_number(hour)}"
    if minute:
        head += f" و {fa_number(minute)} دقیقه"
    return head


def _date_words(match: re.Match) -> str:
    year, month, day = (int(part) for part in match.groups())
    return f"{fa_number(day)} {fa_number(month)} سال {fa_number(year)}"


def _decimal_words(match: re.Match) -> str:
    whole = fa_number(int(match.group(1)))
    fraction = " ".join(fa_number(int(digit)) for digit in match.group(2))
    return f"{whole} ممیز {fraction}"


def _percent_words(match: re.Match) -> str:
    number = match.group(1) or match.group(2) or "0"
    return f"{fa_number(int(number))} درصد"


def clean_for_speech(text: str) -> str:
    """Turn model output into plain spoken Persian words."""
    source = str(text or "")
    if not source.strip():
        return ""
    source = CODE_BLOCK_RE.sub(" ", source)
    source = INLINE_CODE_RE.sub(" ", source)
    source = CODE_LINE_RE.sub(" ", source)
    source = DIACRITICS_RE.sub("", source)
    source = source.translate(ARABIC_FIX)
    source = FOREIGN_SCRIPT_RE.sub(" ", source)
    source = MD_IMAGE_RE.sub("تصویر", source)
    source = MD_LINK_RE.sub(r"\1", source)
    source = URL_RE.sub("لینک", source)
    source = HTML_TAG_RE.sub(" ", source)
    source = PATH_RE.sub(" ", source)
    source = source.replace("**", " ").replace("__", " ")
    source = re.sub(r"[*_#>~|]+", " ", source)
    source = re.sub(r"^\s*[-–—•●]\s+", "", source, flags=re.M)
    source = re.sub(r"^\s*\d+[.)]\s+", "", source, flags=re.M)
    source = EMOJI_RE.sub("", source)
    source = source.translate(FA_DIGITS)
    source = TIME_RE.sub(_time_words, source)
    source = DATE_RE.sub(_date_words, source)
    source = DECIMAL_RE.sub(_decimal_words, source)
    source = PERCENT_RE.sub(_percent_words, source)
    source = NUMBER_RE.sub(lambda match: fa_number(int(match.group(0))), source)
    source = source.replace("‌", "‌")
    source = re.sub(r"[ \t]+", " ", source)
    source = re.sub(r"\n{2,}", "\n", source)
    # Drop any line that has no Persian letters left, so the voice never reads
    # leftover code, a bare link or a Latin-only fragment.
    lines = [line.strip() for line in source.split("\n")]
    kept = [line for line in lines if line and PERSIAN_LETTER_RE.search(line)]
    if not kept:
        return ""
    return "\n".join(kept).strip()


def split_sentences(text: str, max_length: int = 140) -> list[str]:
    parts = [part.strip() for part in SENTENCE_SPLIT.split(text.strip()) if part.strip()]
    sentences: list[str] = []
    for part in parts:
        while len(part) > max_length:
            cut = part.rfind("،", 40, max_length)
            if cut < 40:
                cut = part.rfind(" ", 0, max_length)
            if cut < 40:
                cut = max_length
            sentences.append(part[:cut].strip(" ،"))
            part = part[cut:].strip(" ،")
        if part:
            sentences.append(part)
    return sentences or ([text.strip()] if text.strip() else [])


def sentence_pause(sentence: str) -> float:
    """Silence after a sentence, in seconds, so the voice sounds natural."""
    text = sentence.rstrip()
    if text.endswith(("؟", "?", "!", "…")):
        return 0.34
    if text.endswith((".", "۔")):
        return 0.28
    return 0.12


class TtsError(Exception):
    def __init__(self, code: str, message: str, guide: dict | None = None, detail: str = ""):
        super().__init__(message)
        self.code = code
        self.message = message
        self.guide = guide
        self.detail = detail


class SpeechEngine:
    def __init__(self, models_dir: str | None = None, voices_dir: str | None = None) -> None:
        self.models_dir = models_dir
        self.voices = VoiceManager(voices_dir)
        self.model = None
        self.model_size: str | None = None
        self.lock = asyncio.Lock()

    @property
    def ready(self) -> bool:
        return self.model is not None

    def _load_sync(self, size: str) -> WhisperModel:
        kwargs = {
            "device": "cpu",
            "compute_type": "int8",
            "cpu_threads": max(2, (os.cpu_count() or 2) - 1),
        }
        if self.models_dir:
            kwargs["download_root"] = self.models_dir
            local = self._local_snapshot(size, self.models_dir)
            if local is not None:
                log.info("loading %s from local cache %s", size, local)
                kwargs.pop("download_root")
                return WhisperModel(str(local), **kwargs)
        return WhisperModel(size, **kwargs)

    @staticmethod
    def _local_snapshot(size: str, models_dir: str) -> Path | None:
        """Find a complete model already on disk, so a network drop cannot block us."""
        root = Path(models_dir) / f"models--Systran--faster-whisper-{size}" / "snapshots"
        if not root.is_dir():
            return None
        for snapshot in sorted(root.iterdir(), reverse=True):
            if (snapshot / "model.bin").is_file() and (snapshot / "config.json").is_file():
                return snapshot
        return None

    async def load(self, size: str) -> dict:
        if size not in MODEL_SIZES:
            return {
                "type": "error",
                "code": "unsupported_model",
                "message": MESSAGES["unsupported_model"],
            }

        async with self.lock:
            if self.model is not None and self.model_size == size:
                return {"type": "ready", "model": size}

            self.model = None
            self.model_size = None
            started = time.time()
            try:
                model = await asyncio.to_thread(self._load_sync, size)
            except Exception as exc:  # noqa: BLE001 - report any load failure
                log.exception("model load failed")
                return {
                    "type": "error",
                    "code": "model",
                    "message": MESSAGES["model"],
                    "detail": str(exc)[:500],
                }

            self.model = model
            self.model_size = size
            await asyncio.to_thread(self._warmup_sync)
            elapsed = round(time.time() - started, 1)
            log.info("model %s ready in %ss", size, elapsed)
            return {"type": "ready", "model": size, "load_seconds": elapsed}

    def _warmup_sync(self) -> None:
        """Run one tiny pass so the first real sentence is fast."""
        if self.model is None:
            return
        try:
            audio = np.zeros(16000, dtype=np.float32)
            segments, _info = self.model.transcribe(
                audio,
                language="fa",
                task="transcribe",
                beam_size=1,
                vad_filter=False,
            )
            for _segment in segments:
                pass
        except Exception:  # noqa: BLE001 - warmup is optional
            log.warning("warmup skipped", exc_info=True)

    def _transcribe_sync(self, audio: np.ndarray, language: str | None):
        assert self.model is not None
        started = time.time()
        segments, info = self.model.transcribe(
            audio,
            language=language,
            task="transcribe",
            beam_size=5,
            best_of=5,
            temperature=0.0,
            vad_filter=True,
            vad_parameters={
                "threshold": 0.45,
                "min_speech_duration_ms": 200,
                "min_silence_duration_ms": 450,
                "speech_pad_ms": 250,
            },
            condition_on_previous_text=False,
            initial_prompt=FA_INITIAL_PROMPT if language == "fa" else None,
        )
        text = " ".join(segment.text.strip() for segment in segments if segment.text).strip()
        return text, info.language, round(time.time() - started, 2)

    def _transcribe_fast_sync(self, audio: np.ndarray, language: str | None):
        """One-pass greedy decode for live captions: fast, no VAD, no timestamps."""
        assert self.model is not None
        segments, info = self.model.transcribe(
            audio,
            language=language,
            task="transcribe",
            beam_size=1,
            best_of=1,
            temperature=0.0,
            vad_filter=False,
            condition_on_previous_text=False,
            without_timestamps=True,
            initial_prompt=FA_INITIAL_PROMPT if language == "fa" else None,
        )
        text = " ".join(segment.text.strip() for segment in segments if segment.text).strip()
        return text, info.language

    async def transcribe(self, pcm_bytes: bytes, language: str | None) -> dict:
        if self.model is None:
            return {"type": "error", "code": "not_ready", "message": MESSAGES["not_ready"]}

        if len(pcm_bytes) < 3200:  # shorter than 0.1 s
            return {"type": "error", "code": "audio", "message": MESSAGES["audio"]}

        audio = np.frombuffer(pcm_bytes, dtype="<i2").astype(np.float32) / 32768.0
        if audio.size == 0 or float(np.max(np.abs(audio))) < 0.002:
            return {"type": "error", "code": "audio", "message": MESSAGES["audio"]}

        lang = None if language in (None, "", "auto") else language

        try:
            async with self.lock:
                text, detected, elapsed = await asyncio.to_thread(
                    self._transcribe_sync, audio, lang
                )
        except Exception as exc:  # noqa: BLE001 - report any inference failure
            log.exception("transcription failed")
            return {
                "type": "error",
                "code": "inference",
                "message": MESSAGES["inference"],
                "detail": str(exc)[:500],
            }

        if not text:
            return {"type": "error", "code": "no_speech", "message": MESSAGES["no_speech"]}

        return {
            "type": "transcript",
            "text": text,
            "language": detected,
            "duration": elapsed,
            "model": self.model_size,
        }

    async def transcribe_partial(self, pcm_bytes: bytes, language: str | None) -> dict:
        """A quick caption for the audio heard so far. Skips when the model is busy."""
        if self.model is None:
            return {"type": "partial", "text": ""}
        if self.lock.locked():
            return {"type": "partial", "text": "", "busy": True}

        audio = np.frombuffer(pcm_bytes, dtype="<i2").astype(np.float32) / 32768.0
        if audio.size < 6400:  # shorter than 0.4 s
            return {"type": "partial", "text": ""}

        lang = None if language in (None, "", "auto") else language
        try:
            async with self.lock:
                text, _detected = await asyncio.to_thread(
                    self._transcribe_fast_sync, audio, lang
                )
        except Exception:  # noqa: BLE001 - captions are best effort
            return {"type": "partial", "text": ""}
        return {"type": "partial", "text": text}

    async def preview_voice(self, voice_id: str | None, rate: float) -> dict:
        try:
            voice = self.voices.resolve(voice_id or self.voices.default_id())
            text = self.voices.preview_text(voice["id"])
            chunks = await asyncio.to_thread(self.voices.synthesize, voice["id"], text, rate)
            pcm = b"".join(chunk[0] for chunk in chunks)
            if not pcm:
                raise TtsError("tts_failed", MESSAGES["tts_failed"])
            sample_rate = chunks[0][1]
            return {
                "type": "tts-preview",
                "voice": voice["id"],
                "wav": base64.b64encode(wav_bytes(pcm, sample_rate)).decode("ascii"),
                "sampleRate": sample_rate,
            }
        except TtsError as exc:
            return {
                "type": "error",
                "code": exc.code,
                "message": exc.message,
                "guide": exc.guide,
                "detail": exc.detail,
            }


class VoiceManager:
    """Finds installed Piper voices and synthesizes text with them."""

    def __init__(self, voices_dir: str | None) -> None:
        if voices_dir:
            self.voices_dir = Path(voices_dir).expanduser().resolve()
        else:
            self.voices_dir = Path(__file__).resolve().parent / "voices"
        self.cache: dict[str, object] = {}
        self.lock = threading.Lock()

    def ensure_dir(self) -> None:
        try:
            self.voices_dir.mkdir(parents=True, exist_ok=True)
        except OSError:
            log.exception("cannot create voices folder")

    def _models(self) -> list[Path]:
        if not self.voices_dir.is_dir():
            return []
        return sorted(self.voices_dir.glob("*.onnx"))

    def _describe(self, model: Path) -> dict | None:
        config_path = Path(f"{model}.json")
        if not config_path.is_file():
            return None
        try:
            config = json.loads(config_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

        language = config.get("language") or {}
        code = str(language.get("code") or "")
        native = language.get("name_native") or language.get("name_english") or code or "صدا"
        dataset = str(config.get("dataset") or model.stem)
        quality = str(config.get("quality") or "")
        quality_fa = {
            "medium": "متوسط",
            "high": "بالا",
            "low": "پایین",
            "x_low": "خیلی کم",
        }.get(quality, quality)
        label = f"{native} — {dataset}" + (f" ({quality_fa})" if quality_fa else "")
        audio = config.get("audio") or {}
        return {
            "id": model.stem,
            "label": label,
            "language": code[:2] if code else "und",
            "languageCode": code,
            "languageLabel": native,
            "quality": quality,
            "sampleRate": int(audio.get("sample_rate") or 22050),
        }

    def scan(self) -> list[dict]:
        voices: list[dict] = []
        for model in self._models():
            info = self._describe(model)
            if info:
                voices.append(info)
        voices.sort(key=lambda item: (item["language"] != "fa", item["label"]))
        return voices

    def default_id(self) -> str:
        voices = self.scan()
        for voice in voices:
            if voice["id"] == DEFAULT_VOICE:
                return voice["id"]
        for voice in voices:
            if voice["language"] == "fa":
                return voice["id"]
        return ""

    def guide(self, voice_id: str = DEFAULT_VOICE) -> dict:
        filename = f"{voice_id}.onnx"
        base = DEFAULT_VOICE.split("-")[0] if voice_id == DEFAULT_VOICE else ""
        urls: list[str] = []
        if base == "fa_IR":
            urls = [
                f"{VOICE_BASE_URL}/fa/fa_IR/amir/medium/fa_IR-amir-medium.onnx",
                f"{VOICE_BASE_URL}/fa/fa_IR/amir/medium/fa_IR-amir-medium.onnx.json",
            ]
        return {
            "voice": voice_id,
            "files": [filename, f"{filename}.json"],
            "urls": urls,
            "dir": str(self.voices_dir),
            "downloadPage": "https://huggingface.co/rhasspy/piper-voices/tree/main/fa/fa_IR",
        }

    def describe_all(self) -> dict:
        voices = self.scan()
        missing = None
        if not any(voice["language"] == "fa" for voice in voices):
            missing = self.guide()
            missing["message"] = (
                "صدای فارسی نصب نیست. فایل‌های fa_IR-amir-medium.onnx و "
                "fa_IR-amir-medium.onnx.json را دانلود کن و در پوشه‌ی صداها بگذار."
            )
        return {
            "type": "tts-voices",
            "voices": voices,
            "defaultVoice": self.default_id(),
            "missingPersian": missing,
            "voicesDir": str(self.voices_dir),
        }

    def resolve(self, voice_id: str) -> dict:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", voice_id or ""):
            raise TtsError("voice_missing", MESSAGES["voice_missing"], self.guide())
        for voice in self.scan():
            if voice["id"] == voice_id:
                return voice
        raise TtsError("voice_missing", MESSAGES["voice_missing"], self.guide(voice_id))

    def _load_sync(self, voice_id: str):
        with self.lock:
            if voice_id in self.cache:
                return self.cache[voice_id]
        path = self.voices_dir / f"{voice_id}.onnx"
        if not path.is_file():
            raise TtsError("voice_missing", MESSAGES["voice_missing"], self.guide(voice_id))
        try:
            from piper_tts import PiperVoice
        except ImportError as exc:
            raise TtsError("tts_missing", MESSAGES["tts_missing"], detail=str(exc)) from exc
        try:
            voice = PiperVoice.load(str(path))
        except Exception as exc:  # noqa: BLE001 - report broken voice files
            log.exception("voice load failed")
            raise TtsError(
                "tts_failed",
                "فایل صدای انتخاب‌شده سالم نیست. دوباره دانلودش کن.",
                self.guide(voice_id),
                str(exc),
            ) from exc
        with self.lock:
            self.cache[voice_id] = voice
        return voice

    def synthesize(self, voice_id: str, text: str, rate: float = 1.0) -> list[tuple[bytes, int]]:
        voice = self._load_sync(voice_id)
        try:
            from piper_tts import SynthesisConfig
        except ImportError as exc:
            raise TtsError("tts_missing", MESSAGES["tts_missing"], detail=str(exc)) from exc

        try:
            rate = float(rate)
        except (TypeError, ValueError):
            rate = 1.0
        rate = max(0.6, min(1.6, rate))

        # Persian sounds better with a calm pace and a little natural variation.
        wanted = {
            "length_scale": 1.02 / rate,
            "noise_scale": 0.667,
            "noise_w": 0.6,
            "noise_w_scale": 0.6,
            "normalize_audio": True,
        }
        try:
            from dataclasses import fields as dataclass_fields

            allowed = {field.name for field in dataclass_fields(SynthesisConfig)}
            config = SynthesisConfig(**{key: value for key, value in wanted.items() if key in allowed})
        except Exception:  # noqa: BLE001 - fall back to the plain config
            config = SynthesisConfig(length_scale=1.0 / rate)

        chunks: list[tuple[bytes, int]] = []
        for chunk in voice.synthesize(text, syn_config=config):
            chunks.append((chunk.audio_int16_bytes, chunk.sample_rate))
        return chunks

    def preview_text(self, voice_id: str) -> str:
        for voice in self.scan():
            if voice["id"] == voice_id and voice["language"] == "fa":
                return "سلام رادمن. این یک نمونه از صدای من است."
        return "Hello Radman. This is a sample of my voice."


async def stream_speech(websocket, engine: SpeechEngine, message: dict, speech_id: str, cancel: asyncio.Event) -> None:
    text = str(message.get("text") or "").strip()
    voice_id = str(message.get("voice") or engine.voices.default_id() or "")
    try:
        rate = float(message.get("rate") or 1.0)
    except (TypeError, ValueError):
        rate = 1.0

    async def send(payload: dict) -> None:
        await websocket.send(json.dumps({"id": speech_id, **payload}, ensure_ascii=False))

    try:
        if not text:
            raise TtsError("empty_text", MESSAGES["empty_text"])
        if not voice_id:
            raise TtsError("voice_missing", MESSAGES["voice_missing"], engine.voices.guide())

        engine.voices.resolve(voice_id)
        await send({"type": "speech-start", "voice": voice_id})

        for sentence in split_sentences(clean_for_speech(text)):
            if cancel.is_set():
                break
            chunks = await asyncio.to_thread(engine.voices.synthesize, voice_id, sentence, rate)
            pause = sentence_pause(sentence)
            for index, (pcm, sample_rate) in enumerate(chunks):
                if cancel.is_set():
                    break
                # A short silence after each sentence gives a natural pause.
                if pause and index == len(chunks) - 1:
                    pcm = pcm + b"\x00\x00" * int(sample_rate * pause)
                await send(
                    {
                        "type": "audio",
                        "wav": base64.b64encode(wav_bytes(pcm, sample_rate)).decode("ascii"),
                        "sampleRate": sample_rate,
                        "sentence": sentence,
                    }
                )
        await send({"type": "speech-end", "canceled": cancel.is_set()})
    except TtsError as exc:
        try:
            await send(
                {
                    "type": "error",
                    "code": exc.code,
                    "message": exc.message,
                    "guide": exc.guide,
                    "detail": exc.detail,
                }
            )
        except Exception:  # noqa: BLE001 - socket may be closed
            pass
    except Exception:  # noqa: BLE001 - keep the core alive
        log.exception("speech synthesis failed")
        try:
            await send({"type": "error", "code": "tts_failed", "message": MESSAGES["tts_failed"]})
        except Exception:  # noqa: BLE001
            pass


def _token_from_path(path: str) -> str:
    query = parse_qs(urlparse(path).query)
    return (query.get("token") or [""])[0]


async def handle_connection(websocket, engine: SpeechEngine, token: str) -> None:
    request = getattr(websocket, "request", None)
    path = getattr(request, "path", "") or getattr(websocket, "path", "") or ""
    if not token or _token_from_path(path) != token:
        await websocket.close(code=1008, reason="unauthorized")
        return

    log.info("client connected")
    await websocket.send(
        json.dumps(
            {
                "type": "hello",
                "version": 2,
                "ready": engine.ready,
                "model": engine.model_size,
                "models": MODEL_SIZES,
                "defaultVoice": engine.voices.default_id(),
            }
        )
    )

    cancel_events: dict[str, asyncio.Event] = {}
    tasks: set[asyncio.Task] = set()

    def cancel_all() -> None:
        for event in cancel_events.values():
            event.set()

    try:
        async for raw in websocket:
            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send(
                    json.dumps(
                        {"id": None, "type": "error", "code": "bad_request", "message": MESSAGES["bad_request"]},
                        ensure_ascii=False,
                    )
                )
                continue

            request_id = message.get("id")
            message_type = message.get("type")

            if message_type == "speak":
                speech_id = str(request_id or f"tts-{int(time.time() * 1000)}")
                cancel_all()
                cancel = asyncio.Event()
                cancel_events[speech_id] = cancel
                task = asyncio.create_task(stream_speech(websocket, engine, message, speech_id, cancel))
                tasks.add(task)

                def cleanup(done: asyncio.Task) -> None:
                    tasks.discard(done)
                    cancel_events.pop(speech_id, None)

                task.add_done_callback(cleanup)
                continue

            if message_type == "tts-stop":
                target = message.get("id")
                for speech_id, event in list(cancel_events.items()):
                    if target is None or str(target) == speech_id:
                        event.set()
                continue

            if message_type == "tts-voices":
                result = engine.voices.describe_all()
            elif message_type == "tts-preview":
                result = await engine.preview_voice(message.get("voice"), float(message.get("rate") or 1.0))
            elif message_type == "load":
                result = await engine.load(str(message.get("model") or DEFAULT_MODEL))
            elif message_type == "transcribe":
                try:
                    pcm = base64.b64decode(str(message.get("audio") or ""), validate=True)
                except Exception:  # noqa: BLE001 - malformed base64 from client
                    pcm = b""
                result = await engine.transcribe(pcm, message.get("language"))
            elif message_type == "transcribe-partial":
                try:
                    pcm = base64.b64decode(str(message.get("audio") or ""), validate=True)
                except Exception:  # noqa: BLE001 - malformed base64 from client
                    pcm = b""
                result = await engine.transcribe_partial(pcm, message.get("language"))
            elif message_type == "ping":
                result = {"type": "pong"}
            else:
                result = {
                    "type": "error",
                    "code": "bad_request",
                    "message": MESSAGES["bad_request"],
                }

            await websocket.send(
                json.dumps({"id": request_id, **result}, ensure_ascii=False)
            )
    except Exception:  # noqa: BLE001 - a broken client must not stop the core
        log.exception("connection failed")
    finally:
        cancel_all()
        for task in tasks:
            task.cancel()
        log.info("client disconnected")


async def run(args: argparse.Namespace) -> None:
    engine = SpeechEngine(args.models_dir, args.voices_dir)
    engine.voices.ensure_dir()
    stop_event = asyncio.Event()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except (NotImplementedError, RuntimeError):
            pass

    async with serve(
        lambda websocket: handle_connection(websocket, engine, args.token),
        args.host,
        args.port,
        max_size=MAX_MESSAGE_BYTES,
        ping_interval=20,
        ping_timeout=20,
    ) as server:
        sockets = getattr(server, "sockets", None) or []
        port = sockets[0].getsockname()[1] if sockets else args.port
        print(json.dumps({"event": "listening", "host": args.host, "port": port}), flush=True)
        log.info("listening on %s:%s", args.host, port)
        await stop_event.wait()


def main() -> int:
    parser = argparse.ArgumentParser(description="JARVIS local speech core")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--token", default=os.environ.get("JARVIS_CORE_TOKEN", ""))
    parser.add_argument(
        "--models-dir",
        default=os.environ.get("JARVIS_MODELS_DIR") or None,
        help="folder that keeps the Whisper models (default: user cache)",
    )
    parser.add_argument(
        "--voices-dir",
        default=os.environ.get("JARVIS_VOICES_DIR") or None,
        help="folder that keeps the Piper voices (default: jarvis-core/voices)",
    )
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO if args.verbose else logging.WARNING,
        format="%(asctime)s %(levelname)s %(message)s",
        stream=sys.stderr,
    )

    if args.models_dir:
        os.makedirs(args.models_dir, exist_ok=True)

    try:
        asyncio.run(run(args))
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
