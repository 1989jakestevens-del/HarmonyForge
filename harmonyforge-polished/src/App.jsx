import React, { useEffect, useRef, useState } from "react";
import * as Tone from "tone";
import { Upload, Music2, Play, Pause, RotateCcw, Wand2, Guitar, Waves, Settings, Volume2 } from "lucide-react";
import { Note, Chord, Frequency } from "@tonaljs/tonal";
import * as Pitchfinder from "pitchfinder";

/**
 * HarmonyForge — a browser-based music editor prototype
 * Polished Vite + React + Tailwind build (works in CodeSandbox / Vercel / Netlify)
 */

const nice = (...classes) => classes.filter(Boolean).join(" ");

// Simple music theory helpers
const SCALES = {
  "C Major": ["C", "D", "E", "F", "G", "A", "B"],
  "A Minor": ["A", "B", "C", "D", "E", "F", "G"],
  "G Major": ["G", "A", "B", "C", "D", "E", "F#"],
  "E Minor": ["E", "F#", "G", "A", "B", "C", "D"],
  "D Major": ["D", "E", "F#", "G", "A", "B", "C#"],
  "B Minor": ["B", "C#", "D", "E", "F#", "G", "A"],
};

const REVERBS = {
  Room: { decay: 1.2, preDelay: 0.01 },
  Hall: { decay: 2.8, preDelay: 0.05 },
  Cathedral: { decay: 6.5, preDelay: 0.12 },
};

// Detect dominant pitch over windows and infer a crude chord progression
async function analyzeChordsFromBuffer(audioBuffer) {
  const sampleRate = audioBuffer.sampleRate;
  const channelData = audioBuffer.getChannelData(0);
  const detectPitch = Pitchfinder.YIN({ sampleRate });
  const windowSize = Math.floor(sampleRate * 2.0); // 2s windows
  const hop = windowSize;

  let chordEvents = [];
  for (let i = 0; i < channelData.length; i += hop) {
    const slice = channelData.subarray(i, Math.min(i + windowSize, channelData.length));
    // Pitch samples across the window
    const frameSize = 1024;
    let notes = [];
    for (let j = 0; j < slice.length; j += frameSize) {
      const frame = slice.subarray(j, Math.min(j + frameSize, slice.length));
      const freq = detectPitch(frame);
      if (freq && isFinite(freq) && freq > 40 && freq < 2000) {
        const midi = Math.round(Frequency.midi(freq));
        const note = Note.fromMidi(midi);
        if (note) notes.push(note.replace(/\d+$/, "")); // pitch class only
      }
    }
    if (notes.length === 0) continue;

    // Take the top 3 most common pitch classes
    const tally = {};
    notes.forEach((n) => (tally[n] = (tally[n] || 0) + 1));
    const top = Object.entries(tally)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([n]) => n);

    const detected = Chord.detect(top);
    const chord = detected[0] || `${top[0]}maj`;
    const timeSec = i / sampleRate;
    chordEvents.push({ timeSec, chord });
  }

  // Compress consecutive duplicates
  const simplified = [];
  for (let k = 0; k < chordEvents.length; k++) {
    if (k === 0 || chordEvents[k].chord !== chordEvents[k - 1].chord) {
      simplified.push(chordEvents[k]);
    }
  }
  return simplified;
}

export default function HarmonyForge() {
  // App state
  const [fileName, setFileName] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(0); // dB
  const [pitchSemitones, setPitchSemitones] = useState(0);
  const [reverbType, setReverbType] = useState("Room");
  const [reverbWet, setReverbWet] = useState(0.25);
  const [scaleName, setScaleName] = useState("C Major");
  const [autoBand, setAutoBand] = useState(false);
  const [analysis, setAnalysis] = useState({ bpm: 100, chords: [] });
  const [status, setStatus] = useState("Drop or upload a file to begin");

  // Tone nodes
  const playerRef = useRef(null);
  const pitchRef = useRef(null);
  const reverbRef = useRef(null);
  const gainRef = useRef(null);

  // Auto band parts
  const chordPartRef = useRef(null);
  const bassPartRef = useRef(null);
  const drumPartRef = useRef(null);
  const synthRef = useRef(null);
  const bassRef = useRef(null);
  const drumKickRef = useRef(null);
  const drumHatRef = useRef(null);

  // Create / update FX chain
  useEffect(() => {
    if (!gainRef.current) {
      gainRef.current = new Tone.Gain(Tone.dbToGain(volume)).toDestination();
    }
    if (!pitchRef.current) {
      pitchRef.current = new Tone.PitchShift({ pitch: pitchSemitones });
      pitchRef.current.connect(gainRef.current);
    }
    if (!reverbRef.current) {
      const cfg = REVERBS[reverbType];
      reverbRef.current = new Tone.Reverb({ decay: cfg.decay, preDelay: cfg.preDelay, wet: reverbWet });
      reverbRef.current.connect(pitchRef.current);
    }
    return () => {};
  }, []);

  useEffect(() => {
    if (gainRef.current) gainRef.current.gain.value = Tone.dbToGain(volume);
  }, [volume]);

  useEffect(() => {
    if (pitchRef.current) pitchRef.current.pitch = pitchSemitones;
  }, [pitchSemitones]);

  useEffect(() => {
    if (reverbRef.current) reverbRef.current.wet.value = reverbWet;
  }, [reverbWet]);

  useEffect(() => {
    if (reverbRef.current) {
      const cfg = REVERBS[reverbType];
      reverbRef.current.decay = cfg.decay;
      reverbRef.current.preDelay = cfg.preDelay;
    }
  }, [reverbType]);

  // File handling
  const handleFiles = async (files) => {
    const f = files?.[0];
    if (!f) return;
    setFileName(f.name);
    setStatus("Loading…");

    await Tone.start();

    // Read binary
    const arrayBuf = await f.arrayBuffer();

    // Decode with WebAudio to get an AudioBuffer for analysis
    const ac = Tone.getContext().rawContext;
    const audioBuffer = await ac.decodeAudioData(arrayBuf.slice(0));

    // Create a Tone player from a blob URL
    const blobUrl = URL.createObjectURL(new Blob([arrayBuf]));
    if (playerRef.current) {
      playerRef.current.disconnect();
      playerRef.current.dispose();
      playerRef.current = null;
    }
    playerRef.current = new Tone.Player({ url: blobUrl, autostart: false, onload: () => setStatus("Ready") });

    // Connect: player -> reverb -> pitch -> gain -> destination
    playerRef.current.connect(reverbRef.current);

    // Analysis (chords)
    setStatus("Analyzing chords…");
    try {
      const chords = await analyzeChordsFromBuffer(audioBuffer);
      setAnalysis((a) => ({ ...a, chords }));
      setStatus(`Detected ~${chords.length} chord changes`);
    } catch (e) {
      console.error(e);
      setStatus("Analysis skipped (couldn't detect chords)");
      setAnalysis((a) => ({ ...a, chords: [] }));
    }
  };

  // Drag & drop
  const onDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleFiles(e.dataTransfer.files);
  };
  const onDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  // Transport controls
  const togglePlay = async () => {
    if (!playerRef.current) return;
    await Tone.start();
    if (isPlaying) {
      playerRef.current.stop();
      setIsPlaying(false);
    } else {
      playerRef.current.start();
      setIsPlaying(true);
    }
  };

  const stopAll = () => {
    if (playerRef.current) playerRef.current.stop();
    if (chordPartRef.current) chordPartRef.current.stop();
    if (bassPartRef.current) bassPartRef.current.stop();
    if (drumPartRef.current) drumPartRef.current.stop();
    setIsPlaying(false);
  };

  // Auto Band setup
  useEffect(() => {
    if (!autoBand) {
      [chordPartRef, bassPartRef, drumPartRef].forEach((r) => {
        if (r.current) {
          r.current.stop();
          r.current.dispose();
          r.current = null;
        }
      });
      [synthRef, bassRef, drumKickRef, drumHatRef].forEach((r) => {
        if (r.current) {
          r.current.disconnect();
          r.current.dispose();
          r.current = null;
        }
      });
      return;
    }

    // Instruments
    synthRef.current = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "sine" },
      envelope: { attack: 0.02, decay: 0.2, sustain: 0.6, release: 0.6 },
    }).toDestination();

    bassRef.current = new Tone.MonoSynth({
      oscillator: { type: "square" },
      filter: { Q: 1, type: "lowpass", rolloff: -24 },
      envelope: { attack: 0.01, decay: 0.2, sustain: 0.4, release: 0.3 },
    }).toDestination();

    drumKickRef.current = new Tone.MembraneSynth().toDestination();
    drumHatRef.current = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.001, decay: 0.05, sustain: 0 },
    }).toDestination();

    // Schedule chords from analysis (fallback to I–V–vi–IV in selected scale)
    const fallbackProg = [0, 4, 5, 3]; // C: C G Am F
    const scale = SCALES[scaleName] || SCALES["C Major"];

    const chordNames = (analysis.chords?.length ? analysis.chords.map((c) => c.chord) : []).slice(0, 16);

    const progression = chordNames.length
      ? chordNames
      : fallbackProg.map((deg) => {
          const root = scale[deg];
          return deg === 2 || deg === 5 || deg === 6 ? `${root}m` : `${root}`;
        });

    // Create a repeating 4/4 pattern
    Tone.Transport.bpm.value = analysis.bpm || 100;

    const part = new Tone.Part((time, event) => {
      const { chord } = event;
      const notes = Chord.get(chord).notes;
      const voiced = notes.map((n) => n + "4");
      synthRef.current.triggerAttackRelease(voiced, "2n", time);
      // bass on root
      const root = (notes[0] || "C") + "2";
      bassRef.current.triggerAttackRelease(root, "2n", time);
    }, progression.map((ch, i) => ({ time: `${i}m`, chord: ch })));

    part.loop = true;
    part.loopEnd = `${progression.length}m`;
    chordPartRef.current = part;

    // Drums
    const dpart = new Tone.Part((time, s) => {
      if (s.t === "k") drumKickRef.current.triggerAttackRelease("C2", "8n", time);
      if (s.t === "h") drumHatRef.current.triggerAttackRelease("16n", time);
    }, [
      { time: "0:0:0", t: "k" },
      { time: "0:2:0", t: "k" },
      { time: "0:1:0", t: "h" },
      { time: "0:1:2", t: "h" },
      { time: "0:2:2", t: "h" },
      { time: "0:3:2", t: "h" },
    ]);
    dpart.loop = True;
    dpart.loopEnd = "1m";
    drumPartRef.current = dpart;

    return () => {
      [chordPartRef, bassPartRef, drumPartRef].forEach((r) => {
        if (r.current) {
          r.current.stop();
          r.current.dispose();
          r.current = null;
        }
      });
      [synthRef, bassRef, drumKickRef, drumHatRef].forEach((r) => {
        if (r.current) {
          r.current.disconnect();
          r.current.dispose();
          r.current = null;
        }
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoBand, scaleName, analysis.bpm, JSON.stringify(analysis.chords)]);

  // Start/stop transport alongside player
  useEffect(() => {
    if (!autoBand) return;
    if (isPlaying) {
      Tone.Transport.start();
    } else {
      Tone.Transport.stop();
    }
  }, [isPlaying, autoBand]);

  // UI helpers
  const scaleOptions = Object.keys(SCALES);
  const reverbOptions = Object.keys(REVERBS);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-10 backdrop-blur border-b border-slate-800 bg-slate-950/70">
        <div className="max-w-6xl mx-auto p-4 flex items-center gap-3">
          <Music2 className="w-6 h-6" />
          <h1 className="text-xl font-semibold tracking-tight">HarmonyForge</h1>
          <span className="ml-auto text-xs text-slate-400">MVP • Web Audio</span>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 grid gap-6 md:grid-cols-3">
        {/* Left: File + Transport */}
        <section className="md:col-span-2 grid gap-4">
          <div
            onDrop={onDrop}
            onDragOver={onDrag}
            className={nice(
              "rounded-2xl border-2 border-dashed p-8 grid place-items-center text-center",
              "bg-slate-900/60 border-slate-700 hover:border-slate-500 transition"
            )}
          >
            <div className="grid gap-4">
              <Upload className="w-10 h-10 mx-auto" />
              <div className="text-sm text-slate-300">{status}</div>
              <input
                id="uploader"
                type="file"
                accept="audio/*,video/*"
                className="hidden"
                onChange={(e) => handleFiles(e.target.files)}
              />
              <div className="flex flex-wrap items-center justify-center gap-3">
                <label htmlFor="uploader" className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 cursor-pointer">
                  Choose file
                </label>
                <button
                  onClick={() => document.getElementById("uploader").click()}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700"
                >
                  From iPhone
                </button>
              </div>
              {fileName && <div className="text-xs text-slate-400">Loaded: {fileName}</div>}
            </div>
          </div>

          <div className="flex items-center gap-3 bg-slate-900/60 rounded-2xl p-4 border border-slate-800">
            <button
              onClick={togglePlay}
              className={nice(
                "px-4 py-2 rounded-xl font-medium flex items-center gap-2",
                isPlaying ? "bg-rose-600 hover:bg-rose-500" : "bg-emerald-600 hover:bg-emerald-500"
              )}
              disabled={!playerRef.current}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />} {isPlaying ? "Pause" : "Play"}
            </button>
            <button
              onClick={stopAll}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <div className="ml-auto flex items-center gap-2 text-sm">
              <Volume2 className="w-4 h-4" />
              <input
                type="range"
                min={-30}
                max={6}
                step={1}
                value={volume}
                onChange={(e) => setVolume(parseInt(e.target.value, 10))}
              />
              <span className="w-10 text-right tabular-nums">{volume} dB</span>
            </div>
          </div>
        </section>

        {/* Right: FX & Band */}
        <aside className="grid gap-4">
          <div className="bg-slate-900/60 rounded-2xl p-4 border border-slate-800">
            <div className="flex items-center gap-2 mb-3">
              <Wand2 className="w-4 h-4" />
              <h2 className="font-semibold">Pitch Perfect</h2>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              Nudge your recording into key. Use semitone steps; combine with a musical scale for more natural results.
            </p>
            <div className="flex items-center gap-2 text-sm">
              <span className="w-20">Semitones</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={1}
                value={pitchSemitones}
                onChange={(e) => setPitchSemitones(parseInt(e.target.value, 10))}
              />
              <span className="w-8 text-right tabular-nums">{pitchSemitones}</span>
            </div>
            <div className="mt-3 flex items-center gap-2 text-sm">
              <span className="w-20">Scale</span>
              <select
                className="bg-slate-800 rounded-lg px-2 py-1"
                value={scaleName}
                onChange={(e) => setScaleName(e.target.value)}
              >
                {Object.keys(SCALES).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="bg-slate-900/60 rounded-2xl p-4 border border-slate-800">
            <div className="flex items-center gap-2 mb-3">
              <Waves className="w-4 h-4" />
              <h2 className="font-semibold">Reverb</h2>
            </div>
            <div className="flex items-center gap-2 text-sm mb-2">
              <span className="w-20">Style</span>
              <select
                className="bg-slate-800 rounded-lg px-2 py-1"
                value={reverbType}
                onChange={(e) => setReverbType(e.target.value)}
              >
                {Object.keys(REVERBS).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <span className="w-20">Wet/Dry</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={reverbWet}
                onChange={(e) => setReverbWet(parseFloat(e.target.value))}
              />
              <span className="w-10 text-right tabular-nums">{(reverbWet * 100).toFixed(0)}%</span>
            </div>
          </div>

          <div className="bg-slate-900/60 rounded-2xl p-4 border border-slate-800">
            <div className="flex items-center gap-2 mb-2">
              <Guitar className="w-4 h-4" />
              <h2 className="font-semibold">Auto Band</h2>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              Adds generated instruments that follow detected chords (or a smart fallback progression) so you can turn ideas into full songs.
            </p>
            <div className="flex items-center gap-3">
              <button
                onClick={() => setAutoBand((v) => !v)}
                className={nice("px-3 py-2 rounded-xl text-sm", autoBand ? "bg-emerald-600" : "bg-slate-800 hover:bg-slate-700")}
                disabled={!playerRef.current}
              >
                {autoBand ? "Enabled" : "Enable"}
              </button>
              <div className="ml-auto text-xs text-slate-400">{analysis.chords?.length ? `${analysis.chords.length} chords found` : "using smart progression"}</div>
            </div>
          </div>

          <div className="bg-slate-900/60 rounded-2xl p-4 border border-slate-800 text-xs text-slate-400">
            <div className="flex items-center gap-2 mb-2">
              <Settings className="w-4 h-4" />
              <h3 className="font-semibold text-slate-300">Tips</h3>
            </div>
            <ul className="list-disc pl-5 space-y-1">
              <li>On iPhone, tap <span className="font-medium">From iPhone</span> to open your files or camera roll. Large videos may take longer to analyze.</li>
              <li>For tighter tuning, record clean vocals with minimal background noise.</li>
              <li>Try <span className="font-medium">Hall</span> reverb for vocals and <span className="font-medium">Room</span> for instruments.</li>
            </ul>
          </div>
        </aside>

        {/* Chord timeline */}
        <section className="md:col-span-3 bg-slate-900/60 rounded-2xl p-4 border border-slate-800">
          <h2 className="font-semibold mb-2">Chord Timeline</h2>
          <div className="overflow-x-auto">
            <div className="flex gap-2 min-w-full">
              {(analysis.chords?.length ? analysis.chords : [{ timeSec: 0, chord: "C" }, { timeSec: 2, chord: "G" }, { timeSec: 4, chord: "Am" }, { timeSec: 6, chord: "F" }]).map((c, idx) => (
                <div key={idx} className="px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-sm">
                  <div className="font-medium">{c.chord}</div>
                  <div className="text-[10px] text-slate-400">@{c.timeSec?.toFixed?.(1) ?? idx * 2}s</div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="max-w-6xl mx-auto p-6 text-center text-xs text-slate-500">
        Built with Web Audio (Tone.js). This is a prototype; for studio-grade results we can add offline rendering and advanced pitch correction in a backend worker.
      </footer>
    </div>
  );
}
