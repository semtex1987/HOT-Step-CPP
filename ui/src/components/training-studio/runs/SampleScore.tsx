// SampleScore.tsx — a track's ABC lead sheet (<stem>.abc) in the sample drawer
//
// Read-only: notation drawn by abcjs, its own play/pause/restart transport,
// and the raw text on request. Transcription writes the file elsewhere.

import { useQuery } from '@tanstack/react-query';
import abcjs from 'abcjs';
import 'abcjs/abcjs-audio.css';
import { Loader2 } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trainingQueries as tq } from '@/queries/training-data/queries';
import { ParamLabel } from '@/components/shared/controls/ParamLabel';
import { createScoreController, reportScorePlaybackError, scoreSynthOptions, withBundledScorePrograms } from '@/utils/abc/abcScorePlayback';
import { followNoteInBox } from '@/utils/abc/abcFollow';
import { errorMessage } from '@/utils/format/errorMessage';

interface SampleScoreProps {
  /** null = this PC. */
  worker: string | null;
  datasetId: string;
  sampleId: string;
}

export const SampleScore: React.FC<SampleScoreProps> = ({ worker, datasetId, sampleId }) => {
  const { t } = useTranslation();
  const query = useQuery(tq.sampleAbc(worker, datasetId, sampleId));
  const abc = query.data?.text ?? '';
  const [showText, setShowText] = useState(false);
  const [renderNote, setRenderNote] = useState('');
  const outerRef = useRef<HTMLDivElement>(null);
  const scoreRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLDivElement>(null);

  // Same wiring as the YuE2 lead-sheet preview: draw, then hand the tune to
  // abcjs's transport. Its first Play click is the gesture the browser needs.
  useEffect(() => {
    if (!abc || !scoreRef.current) return;
    scoreRef.current.innerHTML = '';
    let tunes: ReturnType<typeof abcjs.renderAbc>;
    try { tunes = abcjs.renderAbc(scoreRef.current, abc, { responsive: 'resize', add_classes: true }); }
    catch (e) { setRenderNote(errorMessage(e)); return; }
    const warnings = tunes[0]?.warnings;
    setRenderNote(warnings?.length ? warnings.slice(0, 3).join(' | ') : '');
    let control: ReturnType<typeof createScoreController> | null = null;
    if (audioRef.current && tunes[0] && abcjs.synth.supportsAudio()) {
      audioRef.current.innerHTML = '';
      control = createScoreController();
      let lit: Element[] = [];
      const clear = () => { lit.forEach(el => el.classList.remove('abcjs-highlight')); lit = []; };
      control.load(audioRef.current, {
        onStart: clear,
        onFinished: clear,
        onEvent(ev: { elements?: Element[][] }) {
          clear();
          lit = (ev.elements ?? []).flat();
          lit.forEach(el => el.classList.add('abcjs-highlight'));
          followNoteInBox(lit[0], outerRef.current);
        },
      }, { displayLoop: false, displayRestart: true, displayPlay: true, displayProgress: true, displayWarp: false });
      void control.setTune(withBundledScorePrograms(tunes[0]), false, scoreSynthOptions).catch(reportScorePlaybackError);
    }
    // Switching track or closing the drawer stops the synth.
    return () => { try { control?.pause(); } catch { /* nothing was playing */ } };
  }, [abc]);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <ParamLabel
          label={t('trainingStudio.drawer.score', 'Score (ABC)')}
          info={t('trainingStudio.drawer.scoreInfo', 'The lead sheet transcribed from this track, stored as <stem>.abc next to the audio. Play sounds it with a piano synth so you can check it against the recording above. Read-only here; transcribing the track again replaces it.')}
          className="text-xs font-semibold text-zinc-600 dark:text-zinc-400"
        />
        {abc && (
          <button
            type="button"
            onClick={() => setShowText(v => !v)}
            className="ml-auto text-[11px] text-zinc-500 hover:text-amber-500 transition-colors"
          >
            {showText ? t('trainingStudio.drawer.scoreHideText', 'Hide ABC text') : t('trainingStudio.drawer.scoreShowText', 'Show ABC text')}
          </button>
        )}
      </div>
      {query.isPending ? (
        <Loader2 size={12} className="animate-spin text-zinc-500" />
      ) : query.isError ? (
        <span className="text-[11px] text-red-500 dark:text-red-400 break-words">{query.error.message}</span>
      ) : !abc ? (
        <span className="text-[11px] text-zinc-500">{t('trainingStudio.drawer.scoreMissing', 'No score yet. One appears here once this track has been transcribed.')}</span>
      ) : (
        <>
          <div ref={audioRef} />
          <div ref={outerRef} className="max-h-80 bg-white rounded-lg overflow-y-auto overflow-x-hidden">
            <div ref={scoreRef} className="text-black p-2 [&_svg]:fill-current [&_.abcjs-highlight]:fill-amber-500 [&_.abcjs-highlight]:stroke-amber-500" />
          </div>
          {renderNote && <span className="text-[11px] text-amber-600 dark:text-amber-400 break-words">{renderNote}</span>}
          {showText && (
            <pre className="max-h-60 overflow-auto rounded-lg px-3 py-2 text-[11px] leading-relaxed font-mono bg-zinc-100 dark:bg-black/20 border border-zinc-300 dark:border-white/10 text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap">{abc}</pre>
          )}
        </>
      )}
    </div>
  );
};

export default SampleScore;
