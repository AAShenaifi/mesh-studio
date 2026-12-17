// Print Check tab: checks the active mesh for printability (watertight, non-manifold, degenerate,
// floating parts, internal cavities, overhangs, thin walls) and offers one-click fixes (normals, merge,
// best orientation, part removal), each a single undo step. The
// analysis runs in the geometry worker and only on demand (the Check button), so it stays cheap on
// large models. See ../printCheck.ts for the engine logic it reuses.
import { useEffect, useState, type ReactNode } from 'react';
import { NumberInput } from '../../ui/primitives';
import { Panel } from './Panels';
import { fixMerge, fixNormals, fixOrient, fixRemoveParts, orientBlocked, printCheck, type PrintCheck, type PrintLevel } from '../printCheck';
import { usePrintOverlay } from './printThinStore';
import type { StudioObject } from '../types';

const DOT: Record<PrintLevel, string> = { ok: 'bg-ok', warn: 'bg-warn', fail: 'bg-err' };

function Btn({ children, onClick, testid, disabled, title, className = '' }: { children: ReactNode; onClick: () => void; testid?: string; disabled?: boolean; title?: string; className?: string }) {
  return (
    <button type="button" data-testid={testid} disabled={disabled} title={title} onClick={onClick}
      className={`rounded-md border border-line bg-surface-2 px-2 py-1 text-[12px] font-bold text-ink hover:bg-surface-3 disabled:opacity-50 ${className}`}>
      {children}
    </button>
  );
}

export function PrintCheckPanel({ o }: { o: StudioObject }) {
  const [angle, setAngle] = useState(45);
  const [wall, setWall] = useState(0.8);
  const [result, setResult] = useState<PrintCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteOk, setNoteOk] = useState(true);
  const [orienting, setOrienting] = useState(false);
  const [showThin, setShowThin] = useState(true);
  const [showOverhang, setShowOverhang] = useState(true);
  const [showParts, setShowParts] = useState(true);

  // A mesh edit (object id or vertex count) or a move / turn makes the shown result stale.
  const stamp = `${o.id}:${o.mesh.v.length}:${o.position.join(',')}:${o.rotation.join(',')}:${o.scale.join(',')}`;
  const [shownFor, setShownFor] = useState(stamp);
  if (shownFor !== stamp && result) { setResult(null); setNote(null); setShownFor(stamp); }

  // Mirror the highlighted triangles into the viewport overlay; clear on hide, re-check, object swap, unmount.
  const thin = showThin && result?.thinPositions && result.thinPositions.length ? result.thinPositions : null;
  const overhang = showOverhang && result?.overhangPositions && result.overhangPositions.length ? result.overhangPositions : null;
  const parts = showParts && result?.partsPositions && result.partsPositions.length ? result.partsPositions : null;
  useEffect(() => {
    usePrintOverlay.getState().show(thin, overhang, parts, thin || overhang || parts ? o.id : null);
    return () => usePrintOverlay.getState().show(null, null, null, null);
  }, [thin, overhang, parts, o.id]);

  // A fix changes the object, so the shown result is cleared and the outcome noted.
  const done = (msg: string, ok = true) => { setNote(msg); setNoteOk(ok); setResult(null); };
  const blocked = orientBlocked(o);
  const orient = async () => {
    setOrienting(true); setError(null);
    try {
      const r = await fixOrient(o.id, angle);
      if (r.applied) done(r.turn >= 0.01 ? `Turned ${r.turn.toFixed(1)}° and set on the plate. Re-check to confirm.` : 'Set on the plate. Re-check to confirm.');
      else { setNote(r.reason); setNoteOk(false); }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not orient this object.');
    } finally {
      setOrienting(false);
    }
  };

  const run = async () => {
    setBusy(true); setError(null); setNote(null); setNoteOk(true);
    try {
      setResult(await printCheck(o, angle, wall));
      setShownFor(stamp);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not analyse this object.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Print check" icon="printedlook">
      <p className="m-0 mb-2 text-[12px] text-muted">Checks the mesh (with modifiers applied) for a clean, printable solid.</p>
      <div className="mb-2 grid grid-cols-2 gap-2">
        <NumberInput label="Overhang" value={angle} onCommit={setAngle} min={1} max={89} integer suffix="°" compact />
        <NumberInput label="Thin wall" value={wall} onCommit={setWall} min={0.05} max={20} suffix="mm" compact />
      </div>
      <Btn onClick={run} testid="print-check-run" disabled={busy} className="mb-2 w-full">{busy ? 'Checking…' : 'Check'}</Btn>

      {error && <p className="m-0 text-[12px] text-err" role="alert">{error}</p>}

      {result && (
        <div data-testid="print-check-result">
          <ul className="m-0 mb-2 list-none p-0">
            {result.issues.map((i) => (
              <li key={i.id} className="flex items-start gap-2 py-[3px]" data-testid={`print-issue-${i.id}`} data-level={i.level}>
                <span className={`mt-[5px] h-2 w-2 shrink-0 rounded-full ${DOT[i.level]}`} />
                <span className="min-w-0">
                  <span className="text-[12.5px] font-bold text-ink">{i.label}</span>
                  <span className="block text-[11.5px] text-muted">{i.detail}</span>
                </span>
              </li>
            ))}
          </ul>

          <div className="mb-2 grid grid-cols-2 gap-x-3 gap-y-0.5 border-t border-line pt-2 text-[11.5px] text-muted">
            <span>Size</span><span className="text-right font-mono text-ink">{result.size.map((n) => n.toFixed(1)).join(' × ')} mm</span>
            <span>Volume</span><span className="text-right font-mono text-ink">{(result.analysis.volume / 1000).toFixed(2)} cm³</span>
            <span>Thinnest wall</span><span className="text-right font-mono text-ink" data-testid="print-thinnest">{result.thickness && Number.isFinite(result.thickness.min) ? `${result.thickness.min.toFixed(2)} mm` : '—'}</span>
            <span>Support faces</span><span className="text-right font-mono text-ink" data-testid="print-support-faces">{result.overhangCount != null ? result.overhangCount.toLocaleString() : '—'}</span>
            <span>Triangles</span><span className="text-right font-mono text-ink">{result.analysis.triangles.toLocaleString()}</span>
          </div>

          {((result.thinPositions && result.thinPositions.length > 0) || (result.overhangPositions && result.overhangPositions.length > 0) || (result.partsPositions && result.partsPositions.length > 0)) && (
            <div className="mb-2 flex flex-wrap gap-1">
              {result.thinPositions && result.thinPositions.length > 0 && (
                <Btn testid="print-toggle-thin" onClick={() => setShowThin((v) => !v)}>
                  {showThin ? 'Hide thin walls' : 'Show thin walls'}
                </Btn>
              )}
              {result.overhangPositions && result.overhangPositions.length > 0 && (
                <Btn testid="print-toggle-overhang" onClick={() => setShowOverhang((v) => !v)}>
                  {showOverhang ? 'Hide overhangs' : 'Show overhangs'}
                </Btn>
              )}
              {result.partsPositions && result.partsPositions.length > 0 && (
                <Btn testid="print-toggle-parts" onClick={() => setShowParts((v) => !v)}>
                  {showParts ? 'Hide separate parts' : 'Show separate parts'}
                </Btn>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-1 border-t border-line pt-2">
            <Btn testid="print-fix-normals" onClick={() => { fixNormals(o); done('Recalculated normals. Re-check to confirm.'); }}>Recalculate normals</Btn>
            <Btn testid="print-fix-merge" onClick={() => { const n = fixMerge(o); done(`Merged ${n} vertices. Re-check to confirm.`); }}>Merge by distance</Btn>
            <Btn testid="print-fix-orient" onClick={orient} disabled={orienting || !!blocked} title={blocked ?? 'Turn the object so the fewest faces need support, and set it on the plate'}>
              {orienting ? 'Orienting…' : 'Apply best orientation'}
            </Btn>
            {result.baseParts && result.baseParts.separate > 0 && (
              <Btn testid="print-fix-keep-largest" onClick={() => { const n = fixRemoveParts(o.id, 'others'); done(`Removed ${n} ${n === 1 ? 'part' : 'parts'}, kept the largest. Re-check to confirm.`); }}>
                Keep largest part
              </Btn>
            )}
            {result.baseParts && result.baseParts.floating > 0 && (
              <Btn testid="print-fix-floating" onClick={() => { const n = fixRemoveParts(o.id, 'floating'); done(`Removed ${n} floating ${n === 1 ? 'part' : 'parts'}. Re-check to confirm.`); }}>
                Remove floating parts
              </Btn>
            )}
          </div>
          {blocked && <p className="m-0 mt-1 text-[11.5px] text-muted" data-testid="print-orient-blocked">{blocked}</p>}
        </div>
      )}

      {note && (!result || !noteOk) && <p className={`m-0 mt-2 text-[12px] ${noteOk ? 'text-ok' : 'text-muted'}`} data-testid="print-note">{note}</p>}
    </Panel>
  );
}
