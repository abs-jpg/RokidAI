#!/usr/bin/env python3
"""
本地无版权音频资源生成工具（不打入 AIX 包）
生成：
1. assets/audio/sfx/*.wav          — 清晰悦耳的短提示音（正确/错误/滴声/切焦）
2. assets/audio/prompts/*.wav      — 基于本机中文 SAPI (Microsoft Huihui Desktop) 合成的固定离线语音提示
3. assets/audio/songs/*.wav        — 4 首原创中文短歌逐句音频（清晰普通话朗唱 + 柔和五声音阶伴奏）

全部输出统一为 16kHz / 16-bit / 单声道 PCM WAV，体积小巧、零解码风险。
"""

import math
import os
import subprocess
import tempfile
import wave
from pathlib import Path
import numpy as np

SAMPLE_RATE = 22050
ROOT_DIR = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT_DIR / "assets" / "audio"
SFX_DIR = AUDIO_DIR / "sfx"
PROMPTS_DIR = AUDIO_DIR / "prompts"
SONGS_DIR = AUDIO_DIR / "songs"

PROMPTS = {
    "attention_guide": "专注训练。先记住带星号的目标扑克牌，牌扣盖换位时紧盯它移动，停稳后前后滑动镜腿选牌并单击确认。",
    "attention_remember": "请记住这张目标牌。",
    "attention_choose": "请前后滑动镜腿找出刚才的牌。",
    "memory_guide": "记忆训练。先按序号记住购物清单，清单消失后前后滑动镜腿按原顺序依次选出商品。",
    "memory_start": "请按顺序记住购物清单。",
    "memory_recall": "请前后滑动镜腿按顺序选出刚才的商品。",
    "direction_guide": "方向训练。保持坐姿平视前方校准，听到向左转或向右转后小幅转头，也可以滑动镜腿选择方向并单击确认。",
    "direction_calibrate": "请保持坐姿，平视前方。",
    "direction_left": "向左转。",
    "direction_right": "向右转。",
    "direction_recenter": "请缓慢转回正前方。",
    "song_guide": "听辨训练。先记住顶部关键词，听完一句歌后判断有没有关键词。可以说有或没有，也可以点头摇头，或者滑动镜腿选择后单击确认。",
    "song_keywords_intro": "请记住本曲的目标关键词。",
    "song_answer_prompt": "这句里有没有关键词？",
}

SONG_LINES = [
    # song1 《清晨公园》（4 句，五声音阶明快大调 C5-D5-E5-G5-A5）
    ("song1_01", "清晨走进小公园", [523.25, 587.33, 659.25, 783.99, 659.25, 587.33, 523.25]),
    ("song1_02", "温暖阳光照树梢", [659.25, 783.99, 880.00, 783.99, 659.25, 587.33, 659.25]),
    ("song1_03", "鸟儿枝头轻轻唱", [783.99, 659.25, 587.33, 523.25, 587.33, 659.25, 587.33]),
    ("song1_04", "金色阳光满大道", [523.25, 659.25, 783.99, 880.00, 783.99, 659.25, 523.25]),
    # song2 《春日踏青》（5 句，柔和 D 五声）
    ("song2_01", "三月春风轻轻吹", [587.33, 659.25, 739.99, 880.00, 739.99, 659.25, 587.33]),
    ("song2_02", "小桥流水绕村旁", [659.25, 739.99, 880.00, 987.77, 880.00, 739.99, 659.25]),
    ("song2_03", "路边满院飘花香", [880.00, 739.99, 659.25, 587.33, 659.25, 739.99, 880.00]),
    ("song2_04", "老友相伴笑声朗", [739.99, 880.00, 987.77, 880.00, 739.99, 659.25, 739.99]),
    ("song2_05", "迎着春风步履轻", [587.33, 739.99, 880.00, 739.99, 659.25, 587.33, 587.33]),
    # song3 《家常小院》（6 句，温馨 G 五声）
    ("song3_01", "傍晚院里泡清茶", [392.00, 440.00, 493.88, 587.33, 493.88, 440.00, 392.00]),
    ("song3_02", "微风送来阵阵茶香", [493.88, 587.33, 659.25, 587.33, 493.88, 440.00, 493.88, 587.33]),
    ("song3_03", "天边升起一轮明月", [587.33, 659.25, 783.99, 659.25, 587.33, 493.88, 440.00, 493.88]),
    ("song3_04", "邻里围坐话家常", [440.00, 493.88, 587.33, 493.88, 440.00, 392.00, 440.00]),
    ("song3_05", "桌上点心甜又软", [493.88, 587.33, 659.25, 587.33, 493.88, 440.00, 392.00]),
    ("song3_06", "伴着明月心安详", [587.33, 493.88, 440.00, 493.88, 587.33, 440.00, 392.00]),
    # song4 《四季安康》（7 句，舒缓 F 五声）
    ("song4_01", "细细春雨润青苗", [349.23, 392.00, 440.00, 523.25, 440.00, 392.00, 349.23]),
    ("song4_02", "夏日荷塘风清凉", [440.00, 523.25, 587.33, 523.25, 440.00, 392.00, 440.00]),
    ("song4_03", "阵阵秋风吹稻浪", [523.25, 587.33, 698.46, 587.33, 523.25, 440.00, 523.25]),
    ("song4_04", "丰收果园满筐香", [587.33, 523.25, 440.00, 392.00, 440.00, 523.25, 440.00]),
    ("song4_05", "皑皑冬雪映红梅", [440.00, 392.00, 349.23, 392.00, 440.00, 523.25, 440.00]),
    ("song4_06", "岁岁平安身康健", [523.25, 440.00, 392.00, 440.00, 523.25, 587.33, 523.25]),
    ("song4_07", "期盼春雨又一年", [440.00, 523.25, 440.00, 392.00, 349.23, 392.00, 349.23]),
]


def save_wav_mono_16k(path: Path, samples: np.ndarray):
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(samples, -0.98, 0.98)
    pcm = (clipped * 32767.0).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm.tobytes())


def read_wav_as_float_16k(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        rate = wf.getframerate()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)

    if sampwidth == 2:
        data = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif sampwidth == 1:
        data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        raise ValueError(f"Unsupported sample width: {sampwidth}")

    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)

    if rate != SAMPLE_RATE and len(data) > 0:
        target_len = max(1, int(round(len(data) * SAMPLE_RATE / rate)))
        x_old = np.linspace(0.0, 1.0, num=len(data), endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
        data = np.interp(x_new, x_old, data).astype(np.float32)

    # 裁剪首尾静音并保留 40ms 淡入淡出缓冲
    peak = float(np.max(np.abs(data))) if len(data) else 0.0
    if peak > 1e-4:
        mask = np.abs(data) > peak * 0.015
        indices = np.where(mask)[0]
        if len(indices) > 0:
            pad = int(0.04 * SAMPLE_RATE)
            start = max(0, int(indices[0]) - pad)
            end = min(len(data), int(indices[-1]) + pad)
            data = data[start:end]
        # 归一化到清晰舒适响度
        peak2 = float(np.max(np.abs(data)))
        if peak2 > 1e-4:
            data = data * (0.82 / peak2)

    return data


def synth_note(freq: float, duration_s: float, amplitude: float = 0.25, plucked: bool = True) -> np.ndarray:
    n = int(round(duration_s * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    # 柔和基频 + 轻泛音（类似古筝/木琴温暖音色）
    sig = (
        0.72 * np.sin(2.0 * math.pi * freq * t)
        + 0.20 * np.sin(2.0 * math.pi * (2.0 * freq) * t)
        + 0.08 * np.sin(2.0 * math.pi * (3.0 * freq) * t)
    )
    attack = min(n, int(0.012 * SAMPLE_RATE))
    env = np.ones(n, dtype=np.float32)
    if attack > 0:
        env[:attack] = np.linspace(0.0, 1.0, attack, dtype=np.float32)
    if plucked:
        decay = np.exp(-3.4 * t).astype(np.float32)
        env = env * decay
    release = min(n, int(0.04 * SAMPLE_RATE))
    if release > 0:
        env[-release:] *= np.linspace(1.0, 0.0, release, dtype=np.float32)
    return (sig * env * amplitude).astype(np.float32)


def generate_sfx():
    # 1. correct.wav：明亮柔和上行三和弦 (C5 -> E5 -> G5)
    parts = [
        synth_note(523.25, 0.13, 0.45),
        synth_note(659.25, 0.13, 0.48),
        synth_note(783.99, 0.28, 0.52),
    ]
    save_wav_mono_16k(SFX_DIR / "correct.wav", np.concatenate(parts))

    # 2. wrong.wav：温和低沉双音提示 (E4 -> C4)，不刺耳
    parts = [
        synth_note(329.63, 0.18, 0.42),
        synth_note(261.63, 0.30, 0.45),
    ]
    save_wav_mono_16k(SFX_DIR / "wrong.wav", np.concatenate(parts))

    # 3. tick.wav：轻巧节拍滴声
    save_wav_mono_16k(SFX_DIR / "tick.wav", synth_note(880.0, 0.07, 0.32))

    # 4. focus.wav：极轻焦点切换反馈音
    save_wav_mono_16k(SFX_DIR / "focus.wav", synth_note(660.0, 0.055, 0.22))


def batch_synthesize_sapi(items: list[tuple[str, str, int]], tmp_dir: Path):
    """使用 Windows System.Speech (Microsoft Huihui Desktop) 一次性批量合成清晰中文 WAV"""
    lines = [
        "Add-Type -AssemblyName System.Speech",
        "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
        "$voice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1",
        "if ($voice) { $synth.SelectVoice($voice.VoiceInfo.Name) }",
        "$synth.Volume = 100",
    ]
    for key, text, rate in items:
        out_path = str(tmp_dir / f"{key}.wav").replace("'", "''")
        safe_text = text.replace("'", "''")
        lines.append(f"$synth.Rate = {rate}")
        lines.append(f"$synth.SetOutputToWaveFile('{out_path}')")
        lines.append(f"$synth.Speak('{safe_text}')")
        lines.append("$synth.SetOutputToNull()")
    lines.append("$synth.Dispose()")

    ps_script = tmp_dir / "tts_batch.ps1"
    ps_script.write_text("\n".join(lines), encoding="utf-8-sig")

    result = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps_script)],
        capture_output=True,
        text=True,
        check=True,
    )
    if result.stderr.strip():
        print("TTS stderr:", result.stderr.strip())


def build_melody_bed(notes: list[float], total_samples: int) -> np.ndarray:
    """生成与歌词朗唱等长的温和五声音阶伴奏轨，保持人声清晰突出"""
    if total_samples <= 0 or not notes:
        return np.zeros(max(1, total_samples), dtype=np.float32)
    bed = np.zeros(total_samples, dtype=np.float32)
    step = total_samples / len(notes)
    for idx, freq in enumerate(notes):
        start = int(round(idx * step))
        dur = max(0.28, (step / SAMPLE_RATE) * 1.15)
        tone = synth_note(freq, dur, amplitude=0.14, plucked=True)
        end = min(total_samples, start + len(tone))
        bed[start:end] += tone[: end - start]
    # 添加温暖低八度铺底音
    t = np.arange(total_samples, dtype=np.float32) / SAMPLE_RATE
    root_freq = notes[0] * 0.5
    pad_wave = 0.045 * np.sin(2.0 * math.pi * root_freq * t)
    fade = min(total_samples // 4, int(0.18 * SAMPLE_RATE))
    if fade > 0:
        pad_wave[:fade] *= np.linspace(0.0, 1.0, fade, dtype=np.float32)
        pad_wave[-fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32)
    bed += pad_wave.astype(np.float32)
    return bed


def generate_prompts_and_songs():
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        batch_items = []
        # 提示语音：适老温和偏慢语速 (rate = -1)
        for key, text in PROMPTS.items():
            batch_items.append((f"prompt_{key}", text, -1))
        # 歌词音频：清晰平稳语速 (rate = -2)
        for key, text, _ in SONG_LINES:
            batch_items.append((f"song_{key}", text, -2))

        batch_synthesize_sapi(batch_items, tmp_dir)

        for key in PROMPTS:
            raw_path = tmp_dir / f"prompt_{key}.wav"
            samples = read_wav_as_float_16k(raw_path)
            save_wav_mono_16k(PROMPTS_DIR / f"{key}.wav", samples)

        for key, _, notes in SONG_LINES:
            raw_path = tmp_dir / f"song_{key}.wav"
            vocal = read_wav_as_float_16k(raw_path)
            lead_in = int(0.16 * SAMPLE_RATE)
            tail_out = int(0.24 * SAMPLE_RATE)
            total_len = lead_in + len(vocal) + tail_out
            bed = build_melody_bed(notes, total_len)
            mixed = bed.copy()
            mixed[lead_in : lead_in + len(vocal)] += vocal * 0.85
            peak = float(np.max(np.abs(mixed))) if len(mixed) else 1.0
            if peak > 0.92:
                mixed = mixed * (0.92 / peak)
            save_wav_mono_16k(SONGS_DIR / f"{key}.wav", mixed)


def main():
    generate_sfx()
    generate_prompts_and_songs()
    total_files = sorted(AUDIO_DIR.rglob("*.wav"))
    total_kb = sum(f.stat().st_size for f in total_files) / 1024.0
    print(f"Generated {len(total_files)} WAV files ({total_kb:.1f} KB total, {SAMPLE_RATE}Hz).")
    for f in sorted(SONGS_DIR.glob("*.wav")):
        with wave.open(str(f), "rb") as wf:
            dur_ms = int(round(wf.getnframes() * 1000.0 / wf.getframerate()))
            print(f"  {f.stem}: {dur_ms}ms")


if __name__ == "__main__":
    main()
