import * as r from 'replicad';

/**
 * Turn binary/ASCII STL bytes into a solid (or the best shape OCCT can sew).
 *
 * replicad's own importSTL feeds the raw triangle faces straight to MakeSolid,
 * which throws on the disconnected faces StlAPI_Reader produces. We add the
 * BRepBuilderAPI_Sewing step OCCT needs to join the triangles into a closed
 * shell first, then make the solid — so STL/OBJ/3MF/IGES imports become real,
 * editable bodies instead of failing with a WebAssembly exception.
 */
/** Read an OCCT .brep file (its text) as an EXACT B-rep shape — analytic faces, not a mesh. */
export function brepToShape(text: string): r.Shape3D {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const oc = r.getOC() as any;
  const shape = oc.BRepToolsWrapper.Read(text);
  if (!shape || shape.IsNull?.()) throw new Error('OpenCascade could not read the BREP file.');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (r as any).cast(shape) as r.Shape3D;
}

export function stlToSolid(stl: Uint8Array): r.Shape3D {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const oc = r.getOC() as any;
  const name = `imp_${Math.random().toString(36).slice(2)}.stl`;
  oc.FS.writeFile(`/${name}`, stl);
  try {
    const shell = new oc.TopoDS_Shell();
    const reader = new oc.StlAPI_Reader();
    if (!reader.Read(shell, name)) throw new Error('OpenCascade could not read the mesh.');
    // sew the independent triangle faces into a connected shell (the step replicad's importSTL omits)
    const sew = new oc.BRepBuilderAPI_Sewing(1e-3, true, true, true, false);
    sew.Add(shell);
    sew.Perform();
    let sewn = sew.SewedShape();
    // merge adjacent coplanar triangles into single faces (flat regions become one face, not a fan)
    try {
      const up = new oc.ShapeUpgrade_UnifySameDomain(sewn, true, true, false);
      up.Build();
      sewn = up.Shape();
    } catch { /* keep the un-merged shell */ }
    let out = sewn;
    try {
      const mk = new oc.BRepBuilderAPI_MakeSolid();
      mk.Add(oc.TopoDS.Shell(sewn)); // throws if the sewn shape is not a single shell
      out = mk.Solid();
    } catch {
      out = sewn; // open or multi-shell mesh: keep what we sewed (still viewable / usable)
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (r as any).cast(out) as r.Shape3D;
  } finally {
    try { oc.FS.unlink(`/${name}`); } catch { /* already gone */ }
  }
}
