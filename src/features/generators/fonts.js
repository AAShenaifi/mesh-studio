// Fonts the OpenSCAD engine has, shared by the generator catalogues.
export const FONT_TABLE = `
function font_name(k) =
  k == "archivo"  ? "Archivo Black" :
  k == "anton"    ? "Anton" :
  k == "bebas"    ? "Bebas Neue" :
  k == "blackops" ? "Black Ops One" :
  k == "pacifico" ? "Pacifico" :
  k == "sans"     ? "Liberation Sans:style=Bold" :
  k == "serif"    ? "Liberation Serif:style=Bold" :
  k == "mono"     ? "Liberation Mono:style=Bold" :
  k == "stencil"  ? "Allerta Stencil" :
  k == "cairo"    ? "Cairo:style=Black" :
  k == "tajawal"  ? "Tajawal:style=ExtraBold" :
  k == "lalezar"  ? "Lalezar" :
  k == "naskh"    ? "Noto Naskh Arabic:style=Bold" : "Liberation Sans:style=Bold";
function has_arabic(s) = len([for (c = s) if (ord(c) >= 1536 && ord(c) <= 1791) 1]) > 0;
`;

export const FONT_OPTS = 'archivo:Archivo Black, anton:Anton, bebas:Bebas Neue, blackops:Black Ops One, pacifico:Pacifico (script), sans:Sans Bold, serif:Serif Bold, mono:Mono Bold, stencil:Allerta Stencil, cairo:Cairo (Arabic + English), tajawal:Tajawal (Arabic), lalezar:Lalezar (Arabic), naskh:Noto Naskh (Arabic)';
