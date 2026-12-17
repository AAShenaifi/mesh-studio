// The Studio tab: Blender-style polygon modelling, modifiers, sculpting and materials.
import { Ico } from '../ui/Ico';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAppStore } from '../store/useAppStore';
import { activeObject, autosave, INITIAL_DOC, restoreAutosave, setMode, setSelectMode, useStudio, newStudioDoc } from './store';
import { OPERATORS, comboOf, extrude, findOperator, startLoopCut, type Operator } from './operators';
import { modalActive, modalKey, startTransform } from './modal';
import { exportGlb, exportObj, exportStl, importFiles, importFromModel, saveScene, sendToModel } from './io';
import { StudioViewport, contextMenu } from './ui/StudioViewport';
import { AdjustPanel, BrushPanel, CommandPalette, MaterialPanel, ModifierPanel, ObjectPanel, Outliner, PopupMenu } from './ui/Panels';
import { ScenePanel } from './ui/ScenePanels';
import { PrintCheckPanel } from './ui/PrintCheckPanel';
import { MaterialExtras, PaintPanel, RigPanel, UVPanel } from './ui/PaintRigPanels';
import { NodeEditor, UVEditor } from './ui/Editors';
import { CompositorEditor } from './compositor/CompositorEditor';
import { useCompUI } from './compositor/state';
import { SequencerEditor } from './sequencer/SequencerEditor';
import { useSeqUI } from './sequencer/state';
import { RenderWindow } from './ui/RenderWindow';
import { Timeline } from './ui/Timeline';
import { GraphEditor, useAnimUI } from './ui/GraphEditor';
import { NlaEditor } from './ui/NlaEditor';
import { BakePanel } from './ui/DataExtras';
import { AddonManager } from './ui/AddonManager';
import { PhysicsPanel } from './physics/PhysicsPanel';
import './physics/operators';
import './geonodes/operators';
import { GeoNodeEditor } from './geonodes/GeoEditor';
import { useGeoUI, openTree } from './geonodes/actions';
import { initAddons } from './addons/api';
import './io';
import './modeHooks';
import './rigTools';
import { CollectionsPanel, MotionPathPanel, RigExtras } from './ui/SceneExtras';
import './extras';
import { BoneConstraintsPanel, ConstraintsTab, DataPanel } from './ui/RigExtrasPanels';
import type { StudioMode } from './types';

const lastMouse = { x: 300, y: 200 };
const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');

function HeaderButton({ label, onClick, active, testid, title, children }: { label?: string; onClick: () => void; active?: boolean; testid?: string; title?: string; children?: ReactNode }) {
  return (
    <button type="button" title={title ?? label} data-testid={testid} onClick={onClick} className={cx('inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-bold', active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink')}>
      {children}
      {label && <span className="max-2xl:hidden">{label}</span>}
    </button>
  );
}

function Menu({ title, items, testid }: { title: string; items: Operator[]; testid?: string }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  if (!items.length) return null;
  return (
    <>
      <button type="button" data-testid={testid} className="h-7 shrink-0 rounded-md px-2 text-[12px] font-bold text-ink hover:bg-surface-3" onClick={(e) => { const r = (e.target as HTMLElement).getBoundingClientRect(); setPos({ x: r.left, y: r.bottom + 2 }); }}>
        {title}
      </button>
      {pos && <PopupMenu x={pos.x} y={pos.y} items={items} onClose={() => setPos(null)} />}
    </>
  );
}

const uniq = (ops: Operator[]) => {
  const seen = new Set<string>();
  return ops.filter((o) => !seen.has(o.label) && seen.add(o.label));
};
const menuOf = (names: string[], mode: StudioMode) => uniq(OPERATORS.filter((o) => names.includes(o.menu) && o.modes.includes(mode)));

function Header() {
  useStudio((s) => s.addonsVersion);
  const mode = useStudio((s) => s.mode);
  const isArm = useStudio((s) => s.doc.objects.find((o) => o.id === s.active)?.kind === 'armature');
  const isGP = useStudio((s) => s.doc.objects.find((o) => o.id === s.active)?.kind === 'gpencil');
  const uvEd = useStudio((s) => s.uvEditor);
  const nodeEd = useStudio((s) => s.nodeEditor);
  const geoEd = useGeoUI((s) => s.open);
  const compOpen = useCompUI((s) => s.open);
  const seqOpen = useSeqUI((s) => s.open);
  const selectMode = useStudio((s) => s.selectMode);
  const shading = useStudio((s) => s.shading);
  const xray = useStudio((s) => s.xray);
  const wire = useStudio((s) => s.wireOverlay);
  const prop = useStudio((s) => s.proportional);
  const snap = useStudio((s) => s.snap);
  const leftOrbit = useStudio((s) => s.leftOrbit);
  const canUndo = useStudio((s) => s.past.length > 0);
  const canRedo = useStudio((s) => s.future.length > 0);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileItems: Operator[] = [
    { id: 'f.new', label: 'New scene', menu: 'File', modes: ['object'], run: () => { const d = newStudioDoc(); useStudio.setState({ doc: d, past: [], future: [], selected: [], active: null, mode: 'object' }); } },
    { id: 'f.open', label: 'Open / import… (.mstudio .obj .stl .glb .fbx .dae .usd .bvh, pictures)', menu: 'File', modes: ['object'], run: () => fileRef.current?.click() },
    { id: 'f.save', label: 'Save scene (.mstudio)', menu: 'File', key: 'Ctrl+S', modes: ['object', 'edit', 'sculpt'], run: saveScene },
    { id: 'f.model', label: 'Import from the Model tab', menu: 'File', modes: ['object'], run: () => void importFromModel() },
    { id: 'f.obj', label: 'Export OBJ (keeps quads)', menu: 'File', modes: ['object'], run: () => void exportObj() },
    { id: 'f.stl', label: 'Export STL', menu: 'File', modes: ['object'], run: () => void exportStl() },
    { id: 'f.glb', label: 'Export GLB (with materials)', menu: 'File', modes: ['object'], run: () => void exportGlb() },
  ];
  return (
    <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-surface px-2 py-1" data-testid="studio-header">
      <select
        value={mode}
        data-testid="studio-mode"
        onChange={(e) => setMode(e.target.value as StudioMode)}
        className="h-7 rounded-md border border-line-strong bg-surface-2 px-1.5 text-[12px] font-bold"
        title="Mode (Tab: Edit, Ctrl+Tab: Sculpt)"
      >
        <option value="object">Object mode</option>
        <option value="edit">Edit mode</option>
        {!isArm && <option value="sculpt">Sculpt mode</option>}
        {!isArm && <option value="texture">Texture paint</option>}
        {!isArm && <option value="weight">Weight paint</option>}
        {isArm && <option value="pose">Pose mode</option>}
        {isGP && <option value="draw">Draw mode</option>}
      </select>
      {mode === 'edit' && !isArm && (
        <div className="flex gap-0.5 rounded-md border border-line bg-page p-[2px]">
          {(['vert', 'edge', 'face'] as const).map((m, i) => (
            <HeaderButton key={m} testid={`selmode-${m}`} active={selectMode === m} title={`${['Vertex', 'Edge', 'Face'][i]} select (${i + 1})`} onClick={() => setSelectMode(m)}>
              <Ico name={['vertex', 'edgesel', 'facesel'][i]!} size={16} />
            </HeaderButton>
          ))}
        </div>
      )}
      <div className="mx-1 h-5 w-px bg-line" />
      <Menu title="File" items={fileItems} testid="menu-file" />
      <Menu title="View" items={menuOf(['View'], mode)} />
      <Menu title="Select" items={menuOf(['Select'], mode)} />
      {mode !== 'sculpt' && <Menu title="Add" items={menuOf(['Add'], mode)} testid="menu-add" />}
      {mode === 'object' && <Menu title="Object" items={menuOf(['Object', 'Transform'], mode)} testid="menu-object" />}
      {mode === 'edit' && !isArm && <Menu title="Mesh" items={menuOf(['Mesh', 'Transform'], mode)} testid="menu-mesh" />}
      {mode === 'edit' && !isArm && <Menu title="Merge" items={menuOf(['Merge'], mode)} />}
      {mode === 'edit' && !isArm && <Menu title="Delete" items={menuOf(['Delete'], mode)} />}
      {(mode === 'edit' || mode === 'object') && !isArm && <Menu title="UV" items={menuOf(['UV'], mode)} testid="menu-uv" />}
      {mode === 'edit' && isArm && <Menu title="Armature" items={menuOf(['Armature'], mode)} testid="menu-armature" />}
      {mode === 'pose' && <Menu title="Pose" items={menuOf(['Pose'], mode)} testid="menu-pose" />}
      {mode === 'draw' && <Menu title="Draw" items={menuOf(['Draw'], mode)} testid="menu-draw" />}
      {mode === 'sculpt' && <Menu title="Sculpt" items={menuOf(['Sculpt', 'Brush'], mode)} />}
      {mode === 'sculpt' && <Menu title="Mask" items={menuOf(['Mask'], mode)} />}
      {mode === 'object' && <Menu title="Animation" items={menuOf(['Animation'], mode)} />}
      {mode === 'object' && <Menu title="Physics" items={menuOf(['Physics'], mode)} testid="menu-physics" />}
      <Menu title="Render" items={menuOf(['Render'], mode)} testid="menu-render" />
      <Menu title="Add-ons" testid="menu-addons" items={[
        ...menuOf(['Add-ons'], mode),
        { id: 'addons.manage', label: 'Manage add-ons…', menu: 'Add-ons', modes: ['object', 'edit', 'sculpt'], run: () => useStudio.setState({ addonsOpen: true }) },
        { id: 'addons.script', label: 'Script editor…', menu: 'Add-ons', modes: ['object', 'edit', 'sculpt'], run: () => useStudio.setState({ addonsOpen: true }) },
      ]} />
      <HeaderButton testid="toggle-uv-editor" active={uvEd} title="UV editor" onClick={() => useStudio.setState({ uvEditor: !uvEd, nodeEditor: false })} label="UV"><Ico name="parts" size={16} /></HeaderButton>
      <HeaderButton testid="toggle-node-editor" active={nodeEd} title="Shader node editor" onClick={() => useStudio.setState({ nodeEditor: !nodeEd, uvEditor: false })} label="Nodes"><Ico name="material" size={16} /></HeaderButton>
      <HeaderButton testid="toggle-geo-editor" active={geoEd} title="Geometry Node editor + spreadsheet" onClick={() => (geoEd ? useGeoUI.setState({ open: false }) : openTree(useGeoUI.getState().tree))} label="Geometry Nodes"><Ico name="tree" size={16} /></HeaderButton>
      <HeaderButton testid="toggle-compositor" active={compOpen} title="Compositor: node-based post-processing of renders" onClick={() => useCompUI.setState({ open: !compOpen })} label="Compositor"><Ico name="image" size={16} /></HeaderButton>
      <HeaderButton testid="toggle-sequencer" active={seqOpen} title="Video Sequence Editor: edit strips, transitions, titles and sound, export video" onClick={() => useSeqUI.setState({ open: !seqOpen, playing: false })} label="Video"><Ico name="output" size={16} /></HeaderButton>
      <div className="mx-1 h-5 w-px bg-line" />
      <HeaderButton label="Undo" title="Undo (Ctrl+Z)" onClick={() => useStudio.getState().undo()}><Ico name="undo" size={16} className={canUndo ? '' : 'opacity-40'} /></HeaderButton>
      <HeaderButton label="Redo" title="Redo (Ctrl+Shift+Z)" onClick={() => useStudio.getState().redo()}><Ico name="redo" size={16} className={canRedo ? '' : 'opacity-40'} /></HeaderButton>
      <div className="flex-1" />
      {mode === 'edit' && <HeaderButton testid="toggle-proportional" active={prop.on} title="Proportional editing (O); scroll while moving to change the radius" onClick={() => useStudio.setState({ proportional: { ...prop, on: !prop.on } })}><Ico name="proportional" size={16} /></HeaderButton>}
      <HeaderButton testid="toggle-snap" active={snap.on} title="Snap moves / rotations / scales to steps (hold Ctrl to toggle while dragging)" onClick={() => useStudio.setState({ snap: { ...snap, on: !snap.on } })}><Ico name="snap" size={16} /></HeaderButton>
      <HeaderButton testid="toggle-x-ray" active={xray} title="X-ray: see and select through (Alt+Z)" onClick={() => useStudio.setState({ xray: !xray })}><Ico name="xray" size={16} /></HeaderButton>
      <HeaderButton testid="toggle-wire" active={wire} title="Wireframe overlay" onClick={() => useStudio.setState({ wireOverlay: !wire })}><Ico name="wireoverlay" size={16} /></HeaderButton>
      <div className="flex gap-0.5 rounded-md border border-line bg-page p-[2px]" title="Viewport shading (Z)">
        {(['wire', 'solid', 'material', 'rendered'] as const).map((s) => (
          <HeaderButton key={s} testid={`shading-${s}`} active={shading === s} title={{ wire: 'Wireframe', solid: 'Solid', material: 'Material preview', rendered: 'Rendered (path tracing with the scene lights and world)' }[s]} onClick={() => useStudio.setState({ shading: s })}>
            <Ico name={`shade${s}`} size={16} />
            <span className="max-2xl:hidden">{{ wire: 'Wire', solid: 'Solid', material: 'Material', rendered: 'Rendered' }[s]}</span>
          </HeaderButton>
        ))}
      </div>
      <HeaderButton testid="toggle-lmb-orbit" active={leftOrbit} title="Orbit with the left mouse button (for trackpads). Otherwise: middle mouse orbits, Shift+middle pans, Alt+left orbits." onClick={() => useStudio.setState({ leftOrbit: !leftOrbit })}><Ico name="mouse" size={16} /></HeaderButton>
      <div className="mx-1 h-5 w-px bg-line" />
      <HeaderButton label="From Model" testid="studio-import-model" title="Import objects from the Model tab into Studio" onClick={() => void importFromModel()}><Ico name="cube" size={16} /></HeaderButton>
      <HeaderButton label="To Model" testid="studio-send" title="Send the selected objects (or all) to the Model tab, modifiers applied" onClick={() => void sendToModel('model')}><Ico name="tomodel" size={16} /></HeaderButton>
      <HeaderButton label="Print" title="Send to the slicer" onClick={() => void sendToModel('slice')}><Ico name="print" size={16} /></HeaderButton>
      <input ref={fileRef} type="file" multiple hidden accept=".mstudio,.obj,.stl,.glb,.gltf,.fbx,.dae,.usd,.usda,.usdc,.usdz,.bvh,.png,.jpg,.jpeg,.webp" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void importFiles(f); }} data-testid="studio-file" />
    </div>
  );
}

/** Left tool shelf (mouse-friendly versions of the main shortcuts). */
function ToolShelf() {
  const mode = useStudio((s) => s.mode);
  const tool = useStudio((s) => s.tool);
  const T = ({ icon, label, onClick, active, testid }: { icon: string; label: string; onClick: () => void; active?: boolean; testid?: string }) => (
    <button type="button" title={label} data-testid={testid} onClick={onClick} className={cx('flex h-[46px] w-[48px] flex-col items-center justify-center gap-0.5 rounded-lg text-[9.5px] font-bold leading-tight transition-colors', active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink')}>
      <Ico name={icon} size={20} />
      <span className="truncate">{label}</span>
    </button>
  );
  const run = (id: string) => OPERATORS.find((o) => o.id === id)?.run();
  return (
    <div className="flex w-[54px] shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line bg-surface py-1" data-testid="studio-tools">
      {mode !== 'sculpt' && (
        <>
          <T icon="move" label="Move" onClick={() => startTransform('grab')} />
          <T icon="rotate" label="Rotate" onClick={() => startTransform('rotate')} />
          <T icon="scale" label="Scale" onClick={() => startTransform('scale')} />
        </>
      )}
      {mode === 'edit' && (
        <>
          <div className="my-1 h-px w-8 bg-line" />
          <T icon="extrude" label="Extrude" testid="tool-extrude" onClick={extrude} />
          <T icon="inset" label="Inset" onClick={() => run('mesh.inset')} />
          <T icon="bevel" label="Bevel" onClick={() => run('mesh.bevel')} />
          <T icon="loopcut" label="Loop cut" active={tool === 'loopcut'} onClick={startLoopCut} />
          <T icon="subdiv" label="Subdiv" onClick={() => run('mesh.subdivide')} />
          <T icon="fill" label="Fill" onClick={() => run('mesh.fill')} />
          <T icon="spin" label="Spin" onClick={() => run('mesh.spin')} />
          <T icon="delete" label="Delete" onClick={() => run('mesh.delete')} />
        </>
      )}
      {mode === 'object' && (
        <>
          <div className="my-1 h-px w-8 bg-line" />
          <T icon="cube" label="Cube" onClick={() => run('add.cube')} />
          <T icon="sphere" label="Sphere" onClick={() => run('add.uvsphere')} />
          <T icon="cylinder" label="Cylinder" onClick={() => run('add.cylinder')} />
          <T icon="torus" label="Torus" onClick={() => run('add.torus')} />
          <T icon="plane" label="Plane" onClick={() => run('add.plane')} />
          <T icon="duplicate" label="Duplic." onClick={() => run('obj.dup')} />
          <T icon="delete" label="Delete" onClick={() => run('obj.delete')} />
        </>
      )}
    </div>
  );
}

const PTAB_ICONS: Record<string, string> = {
  object: 'cube', modifiers: 'wrench', material: 'material', uv: 'parts', rig: 'bone', data: 'vertex', constraints: 'link',
  physics: 'sim', scene: 'scene', brush: 'brush', paint: 'palette', print: 'printedlook',
};

function Properties() {
  const o = useStudio((s) => s.doc.objects.find((x) => x.id === s.active) ?? null);
  const mode = useStudio((s) => s.mode);
  const panel = useStudio((s) => s.panel);
  const isMeshObj = !!o && (o.kind ?? 'mesh') === 'mesh';
  const meshTabs: Array<[typeof panel, string]> = isMeshObj ? [['modifiers', 'Modifiers'], ['material', 'Material'], ['uv', 'UV'], ['rig', 'Rig'], ['data', 'Data'], ['print', 'Print']] : o?.kind === 'armature' ? [['rig', 'Bones']] : o?.kind === 'gpencil' || o?.kind === 'curve' ? [['data', 'Data']] : [];
  const lead: Array<[typeof panel, string]> = mode === 'sculpt' ? [['brush', 'Brush']] : mode === 'texture' ? [['paint', 'Paint']] : [];
  const tabs: Array<[typeof panel, string]> = [...lead, ['object', 'Object'], ...meshTabs, ...(o ? [['constraints', 'Constraints'] as [typeof panel, string]] : []), ...(o ? [['physics', 'Physics'] as [typeof panel, string]] : []), ['scene', 'Scene']];
  const cur = tabs.some(([t]) => t === panel) ? panel : tabs[0]![0];
  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l border-line bg-surface" data-testid="studio-properties">
      <Outliner />
      <CollectionsPanel />
      {o ? (
        <>
          <div className="flex flex-wrap gap-0.5 border-b border-line px-2 pt-1.5" role="tablist">
            {tabs.map(([t, l]) => (
              <button key={t} type="button" role="tab" aria-selected={cur === t} data-testid={`ptab-${t}`} onClick={() => useStudio.setState({ panel: t })} title={l} className={cx('inline-flex items-center gap-1 rounded-t-md px-1.5 py-1 text-[12px] font-bold', cur === t ? 'bg-surface-3 text-ink' : 'text-muted hover:text-ink')}><Ico name={PTAB_ICONS[t] ?? 'settings'} size={14} />{l}</button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {cur === 'object' && <ObjectPanel o={o} />}
            {cur === 'modifiers' && <ModifierPanel o={o} />}
            {cur === 'material' && <><MaterialPanel o={o} /><MaterialExtras o={o} /><BakePanel o={o} /></>}
            {cur === 'uv' && <UVPanel o={o} />}
            {cur === 'paint' && <PaintPanel o={o} />}
            {cur === 'rig' && <RigPanel o={o} />}
            {cur === 'rig' && o.kind === 'armature' && <><RigExtras o={o} /><BoneConstraintsPanel o={o} /></>}
            {cur === 'object' && <MotionPathPanel />}
            {cur === 'data' && <DataPanel o={o} />}
            {cur === 'constraints' && <ConstraintsTab o={o} />}
            {cur === 'brush' && <BrushPanel />}
            {cur === 'scene' && <ScenePanel />}
            {cur === 'physics' && <PhysicsPanel o={o} />}
            {cur === 'print' && <PrintCheckPanel o={o} />}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <p className="m-0 px-3 pt-3 text-[12.5px] text-muted">Click an object to select it, or add one (Shift+A).</p>
          <ScenePanel />
        </div>
      )}
    </aside>
  );
}

function StatusBar() {
  const mode = useStudio((s) => s.mode);
  const modal = useStudio((s) => s.modal);
  const message = useStudio((s) => s.message);
  const error = useStudio((s) => s.error);
  const o = useStudio((s) => s.doc.objects.find((x) => x.id === s.active));
  const sel = useStudio((s) => s.sel);
  const hints: Record<StudioMode, string> = {
    object: 'Click select · Shift add · Drag box · G/R/S move/rotate/scale · Shift+A add · Shift+D duplicate · Tab edit · Ctrl+Tab sculpt · F3 search · Shift+right-click 3D cursor',
    edit: '1/2/3 vertex/edge/face · E extrude · I inset · Ctrl+B bevel · Ctrl+R loop cut · F fill · M merge · X delete · Alt+click loop · L linked · O proportional',
    sculpt: 'Drag to sculpt · Shift smooth · Ctrl subtract · F radius · Shift+F strength · X draw · C clay · G grab · M mask · Ctrl+R remesh',
    texture: 'Drag on the model to paint · Clone: Ctrl+click the source · Alt+drag or drag empty space to orbit · UV editor shows the image',
    weight: 'Drag to paint the active bone\'s weights (blue 0 → red 1) · click a bone to switch group · Rig panel: brush, groups',
    pose: 'Click a bone to select · drag it to rotate (IK targets move) · G move bone · Shift+I add IK · I insert keyframe · Alt+R clear',
    draw: 'Drag to draw strokes · D draw · E eraser · I blank keyframe · X delete keyframe · middle mouse orbits · Data panel: layers, frames, onion skin, SVG',
  };
  return (
    <div className="flex h-7 shrink-0 items-center gap-3 border-t border-line bg-surface px-3 text-[11.5px]" data-testid="studio-status">
      {modal ? <span className="font-mono font-bold text-accent-hi" data-testid="studio-modal">{modal.readout}</span> : error ? <span className="font-semibold text-err" role="alert">{error}</span> : <span className="truncate text-muted">{message ?? hints[mode]}</span>}
      <div className="flex-1" />
      {o && mode === 'edit' && <span className="font-mono text-muted">{sel.v.size}v {sel.e.size}e {sel.f.size}f selected</span>}
    </div>
  );
}

export default function StudioWorkspace() {
  const [ctx, setCtx] = useState<{ x: number; y: number; add?: boolean } | null>(null);
  const mode = useStudio((s) => s.mode);
  const uvEditor = useStudio((s) => s.uvEditor);
  const nodeEditor = useStudio((s) => s.nodeEditor);
  const geoEditor = useGeoUI((s) => s.open);
  const compEditor = useCompUI((s) => s.open);
  const seqEditor = useSeqUI((s) => s.open);
  const graphEditor = useAnimUI((s) => s.graph), nlaEditor = useAnimUI((s) => s.nla);
  useEffect(() => {
    // first visit: restore the last session
    const s = useStudio.getState();
    if (!s.past.length && s.doc === INITIAL_DOC) restoreAutosave();
    void initAddons();
    const t = setInterval(autosave, 15000);
    const unsub = useStudio.subscribe((st, prev) => { if (st.doc !== prev.doc && !st.modal) scheduleSave(); });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSave = () => { if (timer) clearTimeout(timer); timer = setTimeout(autosave, 2000); };
    return () => { clearInterval(t); unsub(); if (timer) clearTimeout(timer); autosave(); };
  }, []);
  useEffect(() => {
    contextMenu.open = (x, y) => setCtx({ x, y });
    return () => { contextMenu.open = null; };
  }, []);
  // keyboard
  useEffect(() => {
    const track = (e: MouseEvent) => { lastMouse.x = e.clientX; lastMouse.y = e.clientY; };
    window.addEventListener('mousemove', track);
    return () => window.removeEventListener('mousemove', track);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useAppStore.getState().workspace !== 'studio') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (useStudio.getState().paletteOpen) return;
      if (useStudio.getState().addonsOpen) return;
      // like Blender, keys go to the editor under the mouse: the node / UV editors handle their own
      if (document.querySelector('[data-testid=node-editor]:hover, [data-testid=uv-editor]:hover, [data-testid=comp-editor]:hover, [data-testid=seq-editor]:hover, [data-testid=graph-editor]:hover, [data-testid=nla-editor]:hover')) return;
      if (useStudio.getState().renderWindow) { if (e.key === 'Escape') useStudio.setState({ renderWindow: null }); return; }
      if (modalActive()) {
        if (modalKey(e.key, e.shiftKey)) { e.preventDefault(); e.stopPropagation(); }
        return;
      }
      const s = useStudio.getState();
      if (e.key === 'Escape' && s.tool) { useStudio.setState({ tool: null, message: null }); return; }
      const combo = comboOf(e);
      if (combo === 'Shift+A' && s.mode !== 'sculpt') {
        e.preventDefault();
        setCtx({ x: lastMouse.x, y: lastMouse.y, add: true });
        return;
      }
      if (combo === 'F9') { e.preventDefault(); return; }
      if (combo === 'Ctrl+S') { e.preventDefault(); saveScene(); return; }
      const op = findOperator(combo, s.mode);
      if (op) {
        e.preventDefault();
        e.stopPropagation();
        op.run();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const ctxItems = (): Operator[] => {
    const s = useStudio.getState();
    if (ctx?.add) return menuOf(['Add'], s.mode);
    if (s.mode === 'edit') return uniq(OPERATORS.filter((o) => ['mesh.extrude', 'mesh.inset', 'mesh.bevel', 'mesh.loopcut', 'mesh.subdivide', 'mesh.fill', 'mesh.bridge', 'mesh.mergeCenter', 'mesh.mergeDist', 'mesh.dissolveF', 'mesh.delete', 'mesh.flip', 'mesh.recalc', 'mesh.triangulate', 'mesh.quads', 'mesh.smooth', 'mesh.separate', 'mesh.spin'].includes(o.id)));
    if (s.mode === 'sculpt') return menuOf(['Brush', 'Mask', 'Sculpt'], 'sculpt');
    return uniq(OPERATORS.filter((o) => ['obj.smooth', 'obj.autosmooth', 'obj.flat', 'tf.apply', 'origin.geo', 'origin.bottom', 'origin.cursor', 'obj.dup', 'obj.join', 'obj.sepLoose', 'obj.hide', 'obj.delete', 'mode.edit', 'mode.sculpt'].includes(o.id)));
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (files.length) void importFiles(files);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="studio-workspace" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <Header />
      {seqEditor && <SequencerEditor />}
      <div className={seqEditor ? 'hidden' : 'flex min-h-0 flex-1'}>
        <ToolShelf />
        <main className="relative min-w-0 flex-1">
          <StudioViewport />
          <AdjustPanel />
          <CommandPalette />
          {mode === 'object' && !activeObject() && <EmptyHint />}
        </main>
        <Properties />
      </div>
      {uvEditor && <UVEditor />}
      {nodeEditor && <NodeEditor />}
      {geoEditor && <GeoNodeEditor />}
      {compEditor && !seqEditor && <CompositorEditor />}
      {graphEditor && <GraphEditor />}
      {nlaEditor && <NlaEditor />}
      <Timeline />
      <StatusBar />
      <RenderWindow />
      <AddonManager />
      {ctx && <PopupMenu x={ctx.x} y={ctx.y} items={ctxItems()} onClose={() => setCtx(null)} />}
    </div>
  );
}

function EmptyHint() {
  const n = useStudio((s) => s.doc.objects.length);
  if (n) return null;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <div className="pointer-events-auto rounded-lg border border-line bg-surface/90 p-4 text-center text-[13px]">
        <p className="m-0 mb-2 font-bold">Empty scene</p>
        <p className="m-0 mb-3 text-muted">Add a shape (Shift+A), drop an .obj / .stl / .glb here, or bring objects from the Model tab.</p>
        <button type="button" className="rounded border border-accent bg-accent px-3 py-1 font-bold text-white" onClick={() => importFromModel()}>Import from Model</button>
      </div>
    </div>
  );
}
