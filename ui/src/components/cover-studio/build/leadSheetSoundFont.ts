import abcjs, { type MidiBuffer, type MidiBufferOptions, type ProgressUnit } from 'abcjs';
import { createScoreController, withBundledScorePrograms } from '@/utils/abc/abcScorePlayback';
import { SoundFontVoice } from '@/components/midi-studio/soundFontVoice';

type Controller = ReturnType<typeof createScoreController>;
type ScoreBuffer = Pick<MidiBuffer, 'init' | 'prime' | 'start' | 'pause' | 'seek' | 'stop'> & { finished(): void };
type RuntimeController = Controller & {
  midiBuffer: ScoreBuffer;
  runWhenReady(action: (arg: unknown) => unknown, arg: unknown): Promise<unknown>;
};

interface ScoreNote {
  family: string;
  program: number;
  pitch: number;
  velocity: number;
  start: number;
  end: number;
}

/** Swap the audio buffer while keeping abcjs's transport and TimingCallbacks.
 * abcjs 6.7 exposes midiBuffer and runWhenReady at runtime only. */
export function createLeadSheetController() {
  const synth = createScoreController() as RuntimeController;
  const abort = new AbortController();
  const runWhenReady = synth.runWhenReady;
  synth.runWhenReady = (action, arg) => runWhenReady(value => {
    if (!abort.signal.aborted) return action(value);
  }, arg);

  let context: AudioContext;
  let voice: SoundFontVoice | null = null;
  let notes: ScoreNote[] = [];
  let duration = 0;
  let secondsPerBeat = 0;
  let position = 0;
  let rangeEnd = Infinity;
  let startedAt: number | null = null;
  let scheduleTimer: number | undefined;

  const pause = () => {
    if (startedAt !== null) position = Math.min(duration, context.currentTime - startedAt);
    startedAt = null;
    window.clearTimeout(scheduleTimer);
    voice?.stop();
    return position;
  };
  const stop = () => {
    const previous = pause();
    position = 0;
    return previous;
  };

  const start = () => {
    if (!voice || abort.signal.aborted) return;
    const bank = voice;
    startedAt = context.currentTime - position;
    const playFrom = position;
    const origin = startedAt;
    // The transport may seek immediately after starting a bar or section.
    // Wait one task before sending its first notes to the worklet.
    scheduleTimer = window.setTimeout(() => {
      for (const note of notes) {
        const end = Math.min(note.end, rangeEnd);
        if (end <= playFrom || note.start >= rangeEnd - 0.001) continue;
        const from = Math.max(note.start, playFrom);
        bank.play(note.family, note.pitch, note.velocity, origin + from, end - from, true, note.program);
      }
    }, 0);
  };

  synth.midiBuffer = {
    async init({ visualObj, options, millisecondsPerMeasure }: MidiBufferOptions = {}) {
      if (!visualObj || millisecondsPerMeasure === undefined) throw new Error('Missing lead sheet timing');
      context = abcjs.synth.activeAudioContext();
      try {
        voice = await SoundFontVoice.load(context, context.destination, abort.signal);
      } catch (error) {
        if (!abort.signal.aborted) console.warn('Could not load the MIDI Studio SoundFont for lead-sheet playback', error);
      }
      const empty = { loaded: [], cached: [], error: [] };
      if (abort.signal.aborted) {
        voice?.dispose();
        voice = null;
        return empty;
      }
      if (!voice) {
        const fallback = synth.midiBuffer = new abcjs.synth.CreateSynth() as MidiBuffer & { finished(): void };
        return fallback.init({ visualObj: withBundledScorePrograms(visualObj), options, millisecondsPerMeasure });
      }

      // Use the same sequence abcjs uses to prime its TimingCallbacks. The
      // flattened tracks also carry generated chord and percussion notes
      // which have no engraved event, as well as per-voice GM programs.
      const score = visualObj.setUpAudio(options ?? {});
      const meter = visualObj.getMeterFraction();
      const measureSeconds = millisecondsPerMeasure / 1000;
      const wholeNoteSeconds = measureSeconds / (meter?.num && meter.den ? meter.num / meter.den : 1);
      secondsPerBeat = measureSeconds / visualObj.getBeatsPerMeasure();
      duration = score.totalDuration * wholeNoteSeconds;
      notes = score.tracks.flatMap((track, index) => track.flatMap(note => {
        if (note.cmd !== 'note' || note.duration <= 0 || note.volume <= 0) return [];
        const length = note.duration - Math.min(note.gap || 0, note.duration * 2 / 3);
        return [{
          family: note.instrument === 128 ? 'drums' : `track-${index}-${note.instrument}`,
          program: note.instrument,
          pitch: note.pitch,
          velocity: Math.min(127, Math.round(note.volume)),
          start: note.start * wholeNoteSeconds,
          end: (note.start + length) * wholeNoteSeconds,
        }];
      }));
      return empty;
    },
    async prime() { return { status: context.state, duration }; },
    start,
    pause,
    seek(value: number, units?: ProgressUnit) {
      const running = startedAt !== null;
      pause();
      const seconds = units === 'seconds' ? value : units === 'beats' ? value * secondsPerBeat : value * duration;
      position = Math.max(0, Math.min(duration, seconds));
      if (running) start();
    },
    stop,
    finished: stop,
  };

  return {
    synth,
    setRangeEnd(seconds: number) { rangeEnd = seconds; },
    dispose() {
      abort.abort();
      synth.pause();
      voice?.dispose();
      voice = null;
    },
  };
}
