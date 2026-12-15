// Test / scripting hooks for the physics module (window.__meshStudio.studio().physics).
export * from './actions';
export { caches, cachedMesh, particleFrame, hairFrame, fluidFrame, cacheInfo, usePhysicsCache, applyRigidCache, applyRagdollCache } from './cache';
export { bakeRigidBodies, bakeRigid, buildRigidWorld, loadRapier, restDoc, lastRigidBake } from './rigid';
export { bakeDeformable, meshVolume } from './deform';
export { bakeEmitter, bakeHair, hairAt, hairParents, hairChildren, strandLengths, birthFrame } from './particles';
export { bakeFluid, fluidMesh, domainBox } from './fluid';
export { particleSurface } from './marching';
export { buildAnimatedGlb, exportAnimatedGlb } from './exportGlb';
export { physicsRenderParts, strandsToPoly } from './render';
export { collectFields, fieldAccel } from './fields';
export { assignSelectionToGroup } from './PhysicsPanel';
export { fractureDemolition, fractureGlassShatter, fractureObject } from './fracture';
export * from './presets';
export * from './types';
