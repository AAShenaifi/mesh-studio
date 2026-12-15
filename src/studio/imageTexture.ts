import { SRGBColorSpace, TextureLoader, type Texture } from 'three';

const cache = new Map<string, Texture>();
/** Texture of a data URL (shared, kept while the page is open). */
export async function imageTexture(src: string): Promise<Texture> {
  const hit = cache.get(src);
  if (hit) return hit;
  const t = await new TextureLoader().loadAsync(src);
  t.colorSpace = SRGBColorSpace;
  if (cache.size > 40) { const [k, v] = cache.entries().next().value!; v.dispose(); cache.delete(k); }
  cache.set(src, t);
  return t;
}
