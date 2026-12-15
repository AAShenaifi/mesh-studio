// More parametric generators, part 3: MakerLab-style makers (clicker, keycaps, QR codes, bento trays,
// photo frames, dice, ornaments, vases, lanterns) and workshop helpers. Mesh Studio originals.
import { FONT_OPTS, FONT_TABLE } from './fonts.js';

export const MORE_3 = [
{
  id: 'nfc-cutout', cat: 'elec', name: 'NFC Tag Cutout (25×1 mm + Margins)',
  desc: 'Ready-to-subtract cylindrical or coin cutout for embedding a 25 mm NTAG215 NFC sticker/disc inside a 3D print, with XY and Z tolerance margins.',
  scad: `/* [NFC Tag Size] */
tag_diameter = 25; // [10:0.5:50] Tag diameter (mm)
tag_thickness = 1.0; // [0.2:0.1:5] Tag thickness (mm)

/* [Margins / Tolerance] */
xy_margin = 0.2; // [0:0.05:2] Radial clearance per side (mm)
z_margin = 0.2; // [0:0.05:2] Extra height clearance (mm)

/* [Shape & Pause Hint] */
shape = "round"; // [round:Round disc (25 mm NTAG215), notch:Disc with finger notch, rect:Rectangular tag]
rect_length = 25; // [10:0.5:60] Rectangular length if rect (mm)
bottom_cover = 0.6; // [0.2:0.2:3] Bottom cover below tag (mm, for pause-height calculation)

/* [Hidden] */
$fn = 96;
cut_d = tag_diameter + 2 * xy_margin;
cut_h = tag_thickness + z_margin;
if (shape == "rect") {
  translate([-(rect_length + 2 * xy_margin) / 2, -cut_d / 2, 0])
    cube([rect_length + 2 * xy_margin, cut_d, cut_h]);
} else {
  union() {
    cylinder(d = cut_d, h = cut_h);
    if (shape == "notch")
      translate([cut_d / 2 - 1, 0, 0]) cylinder(d = 5, h = cut_h);
  }
}
echo(str("INFO: Cutout size = ", cut_d, " mm dia x ", cut_h, " mm high (tag ", tag_diameter, "x", tag_thickness, " + ", xy_margin, " mm XY / ", z_margin, " mm Z margin)"));
echo(str("INFO: Tip: Set as Negative Part (or right-click in Slice → Add Negative → NFC Cutout) and add a Pause at Z = ", bottom_cover + cut_h, " mm to drop the NFC tag in."));
`},
{
  id: 'keychain-ring', cat: 'acc', name: 'Parametric Keychain Ring',
  desc: 'Custom keyring / loop with exact Inner Diameter (ID), Outer Diameter (OD), thickness, and smooth circular top fillet.',
  scad: `/* [Dimensions] */
inner_d = 22; // [4:0.5:60] Inner Diameter — ID (mm)
outer_d = 30; // [8:0.5:80] Outer Diameter — OD (mm)
thickness = 4.0; // [1.2:0.2:20] Ring thickness (mm)

/* [Edge Fillets] */
top_fillet = 1.2; // [0:0.1:6] Top fillet radius (mm)
bottom_fillet = 0.0; // [0:0.1:6] Bottom fillet radius (mm; 0 = flat for bed adhesion)

/* [Quality] */
segments = 96; // [32:8:160] Smoothness ($fn)

/* [Hidden] */
$fn = segments;
ri = max(1, min(inner_d / 2, outer_d / 2 - 0.6));
ro = max(ri + 0.6, outer_d / 2);
w = ro - ri;
h = max(0.8, thickness);
ft = min(top_fillet, w / 2 - 0.05, h - 0.1);
fb = min(bottom_fillet, w / 2 - 0.05, h - ft - 0.05);

module ring_profile() {
  hull() {
    // bottom inner & outer
    if (fb > 0.05) {
      translate([ri + fb, fb]) circle(r = fb, $fn = 32);
      translate([ro - fb, fb]) circle(r = fb, $fn = 32);
    } else {
      translate([ri, 0]) square([w, 0.05]);
    }
    // top inner & outer (filleted)
    if (ft > 0.05) {
      translate([ri + ft, h - ft]) circle(r = ft, $fn = 32);
      translate([ro - ft, h - ft]) circle(r = ft, $fn = 32);
    } else {
      translate([ri, h - 0.05]) square([w, 0.05]);
    }
  }
}

rotate_extrude(angle = 360, convexity = 4) ring_profile();
echo(str("INFO: Keychain Ring — ID ", ri * 2, " mm, OD ", ro * 2, " mm, Wall ", w, " mm, Thick ", h, " mm, Top Fillet ", ft, " mm"));
`},
{
  id: 'switch-clicker', cat: 'fidget', name: 'Switch Clicker (fidget keychain)',
  desc: 'A real mechanical keyboard switch in a pocket body with your own keycaps: 1 to 24 keys, MX or Choc, shaped caps with icons or letters, key-ring tab.',
  scad: `/* [Layout] */
keys_x = 1; // [1:1:6] Keys across
keys_y = 1; // [1:1:4] Keys deep
switch_type = "mx"; // [mx:MX style (Cherry, Gateron, Kailh Box, Akko…), choc:Kailh Choc v1 low-profile]
pitch = 19.05; // [16:0.05:24] Key spacing (mm)

/* [Body] */
body_shape = "rounded"; // [square:Square, rounded:Rounded corners, round:Round]
corner_r = 3; // [0:0.5:12] Corner radius (mm)
wall = 2.4; // [1.2:0.2:6] Wall around the keys (mm)
frame_cover = 2; // [0:0.5:8] How much of the keycap the frame hides (mm)
cap_gap = 0.6; // [0.2:0.1:2] Gap around the keycaps (mm)
floor_t = 1.2; // [0:0.2:4] Bottom floor (0 = open bottom)
ring = "tab"; // [none:No ring hole, tab:Ring tab at the bottom, ear:Ear at a corner]
ring_d = 4; // [2:0.5:8] Ring hole diameter (mm)

/* [Switch fit] */
hole_extra = 0.1; // [-0.2:0.05:0.5] Extra on the plate hole (mm; MX hole is 14.0, Choc 13.8)
plate_t = 1.5; // [1:0.1:2.2] Plate thickness at the switch clips (mm; MX wants 1.5, Choc 1.2–1.3)

/* [Keycaps] */
caps = true; // Make the keycaps
cap_shape = "square"; // [square:Square, rounded:Rounded square, round:Round, hex:Hexagon, heart:Heart, star:Star]
cap_size = 18; // [12:0.5:24] Keycap size at the bottom (mm)
cap_top = 14.5; // [6:0.5:24] Keycap size at the top (mm)
cap_h = 8; // [3:0.5:14] Keycap height (mm)
top_style = "dish"; // [flat:Flat, dish:Dished, dome:Domed]
top_curve = 0.8; // [0:0.1:3] Dish or dome depth (mm)
cap_wall = 1.2; // [0.8:0.1:3] Keycap wall (mm)
stem_fit = 0.05; // [-0.15:0.01:0.3] Stem fit: bigger is looser (mm)

/* [Keycap mark] */
icon = "none"; // [none:No icon, heart:Heart, star:Star, bolt:Lightning bolt, smile:Smiley, check:Tick, paw:Paw] Icon on the keycap
legend = ""; // Text on the keycap (instead of the icon; leave empty for none)
legend_style = "engraved"; // [engraved:Engraved, raised:Raised]
legend_size = 7; // [2:0.5:16] Legend height (mm)
legend_depth = 0.6; // [0.2:0.1:2] Engrave depth or raise (mm)
font = "archivo"; // [${FONT_OPTS}] Font

/* [Hidden] */
$fn = 64;
${FONT_TABLE}
mx = switch_type == "mx";
hole = (mx ? 14.0 : 13.8) + hole_extra;
below = mx ? 7.4 : 5.6;            // housing + pins under the plate
cavity = mx ? 15.6 : 15.0;          // room for the clips to spring out under the plate
stem_top = mx ? 11.6 : 5.8;         // switch stem top above the plate
engage = mx ? 3.6 : 2.6;            // how far the stem goes into the keycap
skirt = stem_top - engage;          // keycap bottom above the plate
nx = keys_x; ny = keys_y;
open_w = (nx - 1) * pitch + cap_size + 2 * cap_gap;
open_d = (ny - 1) * pitch + cap_size + 2 * cap_gap;
out_w = open_w + 2 * wall;
out_d = open_d + 2 * wall;
H = floor_t + below + plate_t + skirt + frame_cover;
zp = floor_t + below;               // plate bottom
rr = ring_d / 2 + 2;

module outline(w, d, r) {
  if (body_shape == "round" && nx == 1 && ny == 1) circle(d = max(w, d));
  else if (body_shape == "square" || r <= 0) square([w, d], center = true);
  else offset(r = min(r, w / 2 - 0.01, d / 2 - 0.01)) square([w - 2 * min(r, w / 2 - 0.01), d - 2 * min(r, d / 2 - 0.01)], center = true);
}
module key_centres() for (i = [0 : nx - 1], j = [0 : ny - 1]) translate([(i - (nx - 1) / 2) * pitch, (j - (ny - 1) / 2) * pitch]) children();

module body() {
  difference() {
    union() {
      linear_extrude(H) outline(out_w, out_d, corner_r);
      if (ring == "tab") hull() {
        translate([0, -out_d / 2 + 1, 0]) cylinder(r = rr, h = 3);
        translate([0, -out_d / 2 - rr + 0.5, 0]) cylinder(r = rr, h = 3);
      }
      if (ring == "ear") translate([out_w / 2 - 1, out_d / 2 - 1, 0]) cylinder(r = rr, h = H);
    }
    // keycap well above the plate
    translate([0, 0, zp + plate_t]) linear_extrude(H) outline(open_w, open_d, max(0, corner_r - wall));
    // switch holes through the plate and room for the switch bodies below
    key_centres() {
      translate([-hole / 2, -hole / 2, zp - 1]) cube([hole, hole, plate_t + 2]);
      translate([-cavity / 2, -cavity / 2, floor_t > 0 ? floor_t : -1]) cube([cavity, cavity, below - (floor_t > 0 ? 0 : -1)]);
    }
    if (ring == "tab") translate([0, -out_d / 2 - rr + 0.5, -1]) cylinder(d = ring_d, h = 5);
    if (ring == "ear") translate([out_w / 2 + rr * 0.3, out_d / 2 + rr * 0.3, -1]) cylinder(d = ring_d, h = H + 2);
  }
}

module cap2d(s) {
  if (cap_shape == "square") offset(r = 0.8) square(s - 1.6, center = true);
  else if (cap_shape == "rounded") offset(r = s * 0.18) square(s * 0.64, center = true);
  else if (cap_shape == "round") circle(d = s);
  else if (cap_shape == "hex") circle(d = s / cos(30), $fn = 6);
  else if (cap_shape == "heart") scale(s / 20) translate([0, -1.2]) union() {
    rotate(45) square(11, center = true);
    translate([-3.9, 3.9]) circle(r = 5.5);
    translate([3.9, 3.9]) circle(r = 5.5);
  }
  else if (cap_shape == "star") offset(r = s * 0.04) polygon([for (k = [0 : 9]) let(a = 90 + k * 36, r = (k % 2 ? 0.25 : 0.52) * s) [r * cos(a), r * sin(a)]]);
}

top_w = min(cap_top, cap_size);
dish_r = (top_w * top_w / 4 + top_curve * top_curve) / (2 * max(top_curve, 0.01));
module cap_solid() {
  k = top_w / cap_size;
  intersection() {
    linear_extrude(cap_h, scale = k) cap2d(cap_size);
    if (top_style == "dome" && top_curve > 0) translate([0, 0, cap_h - dish_r]) sphere(r = dish_r, $fn = 128);
    else translate([-50, -50, -1]) cube([100, 100, cap_h + 1]);
  }
}
roof = 1.4 + (top_style == "dish" ? top_curve : 0);
module keycap() {
  k = top_w / cap_size;
  inner_h = cap_h - roof;
  difference() {
    union() {
      difference() {
        cap_solid();
        // hollow inside
        translate([0, 0, -0.01]) linear_extrude(inner_h + 0.01, scale = 1 - (1 - k) * inner_h / cap_h) offset(delta = -cap_wall) cap2d(cap_size);
      }
      // stem from the bed to the roof (prints upright without supports)
      if (mx) cylinder(d = 5.5, h = inner_h + 0.2);
      else for (sx = [-1, 1]) translate([sx * 2.85 - 0.6 + stem_fit / 2, -1.5 + stem_fit / 2, 0]) cube([1.2 - stem_fit, 3.0 - stem_fit, inner_h + 0.2]);
    }
    if (mx) translate([0, 0, -0.01]) {
      // cross socket for the switch stem
      translate([-(4.1 + stem_fit) / 2, -(1.32 + stem_fit) / 2, 0]) cube([4.1 + stem_fit, 1.32 + stem_fit, engage + 0.4]);
      translate([-(1.32 + stem_fit) / 2, -(4.1 + stem_fit) / 2, 0]) cube([1.32 + stem_fit, 4.1 + stem_fit, engage + 0.4]);
    }
    if (top_style == "dish" && top_curve > 0) translate([0, 0, cap_h - top_curve + dish_r]) sphere(r = dish_r, $fn = 128);
    if (has_mark && legend_style == "engraved") translate([0, 0, cap_h - (top_style == "dish" ? top_curve : 0) - legend_depth]) linear_extrude(cap_h) mark2d();
  }
  if (has_mark && legend_style == "raised") translate([0, 0, cap_h - (top_style == "dish" ? top_curve : top_style == "dome" ? 0.2 : 0) - 0.05]) linear_extrude(legend_depth + 0.05) mark2d();
}
module icon2d(s) {
  if (icon == "heart") scale(s / 20) translate([0, -1.2]) union() { rotate(45) square(11, center = true); translate([-3.9, 3.9]) circle(r = 5.5); translate([3.9, 3.9]) circle(r = 5.5); }
  else if (icon == "star") polygon([for (k = [0 : 9]) let(a = 90 + k * 36, r = (k % 2 ? 0.21 : 0.5) * s) [r * cos(a), r * sin(a)]]);
  else if (icon == "bolt") scale(s / 20) polygon([[2, 10], [-6, -1], [-0.5, -1], [-3, -10], [6, 2], [0.5, 2]]);
  else if (icon == "smile") scale(s / 20) difference() { circle(r = 10); translate([-3.5, 3]) circle(r = 1.8); translate([3.5, 3]) circle(r = 1.8); difference() { circle(r = 6.5); circle(r = 4.7); translate([-10, -1]) square([20, 12]); } }
  else if (icon == "check") scale(s / 20) polygon([[-9, 1], [-6, 4], [-2.5, 0.5], [6.5, 9.5], [9.5, 6.5], [-2.5, -5.5]]);
  else if (icon == "paw") scale(s / 20) union() { translate([0, -3]) scale([1.25, 1]) circle(r = 5); for (p = [[-7, 3, 2.4], [-2.6, 7.2, 2.5], [2.6, 7.2, 2.5], [7, 3, 2.4]]) translate([p[0], p[1]]) scale([0.85, 1.1]) circle(r = p[2]); }
}
module mark2d() { if (legend != "") legend2d(); else if (icon != "none") icon2d(legend_size * 1.4); }
has_mark = legend != "" || icon != "none";
module legend2d() text(legend, size = legend_size, font = font_name(font), halign = "center", valign = "center",
  direction = has_arabic(legend) ? "rtl" : "ltr", script = has_arabic(legend) ? "arabic" : "latin");

body();
if (caps) translate([out_w / 2 + cap_size / 2 + 6, 0, 0]) for (i = [0 : nx * ny - 1]) translate([floor(i / ny) * (cap_size + 3), (i % ny - (ny - 1) / 2) * (cap_size + 3), 0]) keycap();
echo(str("INFO: Fits ", mx ? "MX-style switches (Cherry MX, Gateron, Kailh Box, Akko…)" : "Kailh Choc v1 low-profile switches", ". Body ", round(out_w * 10) / 10, " × ", round(out_d * 10) / 10, " × ", round(H * 10) / 10, " mm."));
echo(str("INFO: Print the body and the keycaps upright, no supports. Push each switch into its hole from the top until the clips snap, then press the keycap on."));
echo(str("INFO: Keycap sits ", round(skirt * 10) / 10, " mm above the plate; the frame covers ", frame_cover, " mm of it."));
`},
{
  id: 'custom-keycap', cat: 'fidget', name: 'Custom Keycaps',
  desc: 'Printable keycaps for MX or Choc switches: shapes, 1u to 3u, dished or domed tops, a legend per cap.',
  scad: `/* [Keycaps] */
switch_type = "mx"; // [mx:MX style stem (Cherry, Gateron, Kailh Box, Akko…), choc:Kailh Choc v1 low-profile]
legends = "A,B,C"; // One keycap per comma-separated legend (use a single space for a blank cap)
icon = "none"; // [none:No icon, heart:Heart, star:Star, bolt:Lightning bolt, smile:Smiley, check:Tick, paw:Paw] Icon (used when a legend is blank)
cap_shape = "square"; // [square:Square, rounded:Rounded square, round:Round, hex:Hexagon, heart:Heart, star:Star]
units = 1; // [1:0.25:3] Width in key units (1u = 18 mm wide on a 19.05 mm grid)
cap_size = 18; // [12:0.5:24] Keycap depth at the bottom (mm)
cap_top = 14.5; // [6:0.5:24] Keycap depth at the top (mm)
cap_h = 8; // [3:0.5:14] Keycap height (mm)
top_style = "dish"; // [flat:Flat, dish:Dished, dome:Domed]
top_curve = 0.8; // [0:0.1:3] Dish or dome depth (mm)
cap_wall = 1.2; // [0.8:0.1:3] Wall (mm)
stem_fit = 0.05; // [-0.15:0.01:0.3] Stem fit: bigger is looser (mm)

/* [Legend] */
legend_style = "engraved"; // [engraved:Engraved, raised:Raised]
legend_size = 7; // [2:0.5:16] Legend height (mm)
legend_depth = 0.6; // [0.2:0.1:2] Engrave depth or raise (mm)
font = "archivo"; // [${FONT_OPTS}] Font

/* [Hidden] */
$fn = 64;
${FONT_TABLE}
mx = switch_type == "mx";
engage = mx ? 3.6 : 2.6;
function split(s, sep = ",", i = 0, cur = "") = i >= len(s) ? [cur] : s[i] == sep ? concat([cur], split(s, sep, i + 1, "")) : split(s, sep, i + 1, str(cur, s[i]));
list = split(legends);
legend = "";
module cap2d(s) scale([units > 1 && cap_shape != "round" ? (s + (units - 1) * 19.05) / s : 1, 1]) cap2d0(s);
module cap2d0(s) {
  if (cap_shape == "square") offset(r = 0.8) square(s - 1.6, center = true);
  else if (cap_shape == "rounded") offset(r = s * 0.18) square(s * 0.64, center = true);
  else if (cap_shape == "round") circle(d = s);
  else if (cap_shape == "hex") circle(d = s / cos(30), $fn = 6);
  else if (cap_shape == "heart") scale(s / 20) translate([0, -1.2]) union() {
    rotate(45) square(11, center = true);
    translate([-3.9, 3.9]) circle(r = 5.5);
    translate([3.9, 3.9]) circle(r = 5.5);
  }
  else if (cap_shape == "star") offset(r = s * 0.04) polygon([for (k = [0 : 9]) let(a = 90 + k * 36, r = (k % 2 ? 0.25 : 0.52) * s) [r * cos(a), r * sin(a)]]);
}

top_w = min(cap_top, cap_size);
dish_r = (top_w * top_w / 4 + top_curve * top_curve) / (2 * max(top_curve, 0.01));
module cap_solid() {
  k = top_w / cap_size;
  intersection() {
    linear_extrude(cap_h, scale = k) cap2d(cap_size);
    if (top_style == "dome" && top_curve > 0) translate([0, 0, cap_h - dish_r]) sphere(r = dish_r, $fn = 128);
    else translate([-50, -50, -1]) cube([100, 100, cap_h + 1]);
  }
}
roof = 1.4 + (top_style == "dish" ? top_curve : 0);
module keycap(lg) {
  k = top_w / cap_size;
  inner_h = cap_h - roof;
  difference() {
    union() {
      difference() {
        cap_solid();
        // hollow inside
        translate([0, 0, -0.01]) linear_extrude(inner_h + 0.01, scale = 1 - (1 - k) * inner_h / cap_h) offset(delta = -cap_wall) cap2d(cap_size);
      }
      // stem from the bed to the roof (prints upright without supports)
      if (mx) cylinder(d = 5.5, h = inner_h + 0.2);
      else for (sx = [-1, 1]) translate([sx * 2.85 - 0.6 + stem_fit / 2, -1.5 + stem_fit / 2, 0]) cube([1.2 - stem_fit, 3.0 - stem_fit, inner_h + 0.2]);
    }
    if (mx) translate([0, 0, -0.01]) {
      // cross socket for the switch stem
      translate([-(4.1 + stem_fit) / 2, -(1.32 + stem_fit) / 2, 0]) cube([4.1 + stem_fit, 1.32 + stem_fit, engage + 0.4]);
      translate([-(1.32 + stem_fit) / 2, -(4.1 + stem_fit) / 2, 0]) cube([1.32 + stem_fit, 4.1 + stem_fit, engage + 0.4]);
    }
    if (top_style == "dish" && top_curve > 0) translate([0, 0, cap_h - top_curve + dish_r]) sphere(r = dish_r, $fn = 128);
    if ((lg != "" && lg != " " || icon != "none") && legend_style == "engraved") translate([0, 0, cap_h - (top_style == "dish" ? top_curve : 0) - legend_depth]) linear_extrude(cap_h) mark2d(lg);
  }
  if ((lg != "" && lg != " " || icon != "none") && legend_style == "raised") translate([0, 0, cap_h - (top_style == "dish" ? top_curve : top_style == "dome" ? 0.2 : 0) - 0.05]) linear_extrude(legend_depth + 0.05) mark2d(lg);
}
module icon2d(s) {
  if (icon == "heart") scale(s / 20) translate([0, -1.2]) union() { rotate(45) square(11, center = true); translate([-3.9, 3.9]) circle(r = 5.5); translate([3.9, 3.9]) circle(r = 5.5); }
  else if (icon == "star") polygon([for (k = [0 : 9]) let(a = 90 + k * 36, r = (k % 2 ? 0.21 : 0.5) * s) [r * cos(a), r * sin(a)]]);
  else if (icon == "bolt") scale(s / 20) polygon([[2, 10], [-6, -1], [-0.5, -1], [-3, -10], [6, 2], [0.5, 2]]);
  else if (icon == "smile") scale(s / 20) difference() { circle(r = 10); translate([-3.5, 3]) circle(r = 1.8); translate([3.5, 3]) circle(r = 1.8); difference() { circle(r = 6.5); circle(r = 4.7); translate([-10, -1]) square([20, 12]); } }
  else if (icon == "check") scale(s / 20) polygon([[-9, 1], [-6, 4], [-2.5, 0.5], [6.5, 9.5], [9.5, 6.5], [-2.5, -5.5]]);
  else if (icon == "paw") scale(s / 20) union() { translate([0, -3]) scale([1.25, 1]) circle(r = 5); for (p = [[-7, 3, 2.4], [-2.6, 7.2, 2.5], [2.6, 7.2, 2.5], [7, 3, 2.4]]) translate([p[0], p[1]]) scale([0.85, 1.1]) circle(r = p[2]); }
}
module mark2d(lg) { if (lg != "" && lg != " ") legend2d(lg); else if (icon != "none") icon2d(legend_size * 1.4); }
module legend2d(lg) text(lg, size = legend_size, font = font_name(font), halign = "center", valign = "center",
  direction = has_arabic(lg) ? "rtl" : "ltr", script = has_arabic(lg) ? "arabic" : "latin");


pitchx = cap_size + (units - 1) * 19.05 + 4;
for (i = [0 : len(list) - 1]) translate([(i % 4) * pitchx, -floor(i / 4) * (cap_size + 4), 0]) keycap(list[i]);
echo(str("INFO: ", len(list), " keycap", len(list) > 1 ? "s" : "", " for ", mx ? "MX-style" : "Kailh Choc v1", " switches. Print upright, no supports; the stem runs down to the bed."));
echo("INFO: If the stem is too tight, raise Stem fit by 0.05 mm and print again.");
`},
{
  id: 'qr-code', cat: 'text', name: 'QR Code Tag',
  desc: 'Type a link or text and get a printable QR code: plate, key tag or fridge magnet, raised, engraved or two-colour flush.',
  scad: `// mesh-studio:prep=qr
/* [QR code] */
qr_text = "https://example.com"; // Link or text in the code
qr_ecc = "M"; // [L:Low (7% damage OK), M:Medium (15%), Q:Quartile (25%), H:High (30%, room for a logo)]
qr_size = 50; // [15:1:200] Code width (mm)
style = "raised"; // [raised:Raised dark squares, engraved:Engraved dark squares, flush:Flush two-colour (swap filament at the layer shown)]
code_h = 0.8; // [0.2:0.2:4] Raise or engrave depth (mm)
quiet = 2; // [1:1:4] Light border around the code (squares)

/* [Plate] */
plate = "rounded"; // [square:Square, rounded:Rounded, tag:Key tag with a ring hole, magnet:Fridge magnet (pockets on the back)]
plate_t = 2.4; // [1:0.2:6] Plate thickness (mm)
label = "SCAN ME"; // Text under the code (leave empty for none)
label_size = 5; // [2:0.5:15] Text height (mm)
font = "archivo"; // [${FONT_OPTS}] Font

/* [Hidden] */
qr_bits = "111111100101001111111100000101110001000001101110101000101011101101110101100101011101101110100011001011101100000100110001000001111111101010101111111000000001101100000000110101111001101101011001001111010001101100100010001111111001110110101101011000011011110110110110011101101001101111000000001100011001000100111111101111111001000001010101010000101110101101110000101101110101111000110101101110100001111111001100000100011011010000111111101011110110010";
qr_n = 21;
$fn = 48;
${FONT_TABLE}
m = qr_size / qr_n;                          // one module
side = qr_size + 2 * quiet * m;
lab_h = label == "" ? 0 : label_size + 3;
w = side;
d = side + lab_h;
function run_len(row, c) = c < len(row) && row[c] == 1 ? 1 + run_len(row, c + 1) : 0;
module bits2d() {
  // one rectangle per run of dark squares in a row (much faster than one square each)
  for (r = [0 : qr_n - 1]) {
    row = [for (c = [0 : qr_n - 1]) qr_bits[r * qr_n + c] == "1" ? 1 : 0];
    for (c = [0 : qr_n - 1]) if (row[c] == 1 && (c == 0 || row[c - 1] == 0)) {
      run = run_len(row, c);
      translate([-qr_size / 2 + c * m, qr_size / 2 - (r + 1) * m]) square([run * m + 0.001, m + 0.001]);
    }
  }
}
module plate2d() {
  translate([0, -lab_h / 2]) {
    if (plate == "square") square([w, d], center = true);
    else offset(r = 3) square([w - 6, d - 6], center = true);
  }
  if (plate == "tag") translate([0, side / 2]) difference() { circle(r = 6); }
}
code_y = 0;
difference() {
  union() {
    linear_extrude(plate_t) plate2d();
    if (style == "raised") translate([0, code_y, plate_t - 0.01]) linear_extrude(code_h + 0.01) bits2d();
    if (style == "raised" && label != "") translate([0, -side / 2 - lab_h / 2 + 1, plate_t - 0.01]) linear_extrude(code_h + 0.01) lab2d();
  }
  if (style != "raised") translate([0, code_y, plate_t - code_h]) linear_extrude(code_h + 1) bits2d();
  if (style != "raised" && label != "") translate([0, -side / 2 - lab_h / 2 + 1, plate_t - code_h]) linear_extrude(code_h + 1) lab2d();
  if (plate == "tag") translate([0, side / 2 + 2, -1]) cylinder(d = 5, h = plate_t + 2);
  if (plate == "magnet") for (x = [-1, 1]) translate([x * side / 4, -lab_h / 2, -0.01]) cylinder(d = 10.3, h = min(3.1, plate_t - 0.8));
}
if (style == "flush") translate([0, code_y, plate_t - code_h]) linear_extrude(code_h) bits2d();
module lab2d() text(label, size = label_size, font = font_name(font), halign = "center", valign = "center",
  direction = has_arabic(label) ? "rtl" : "ltr", script = has_arabic(label) ? "arabic" : "latin");
if (plate == "magnet") echo("INFO: Pockets fit 10 × 3 mm round magnets (glue them in).");
echo(str("INFO: QR version ", (qr_n - 17) / 4, " (", qr_n, " × ", qr_n, " squares), each square ", round(m * 100) / 100, " mm. Keep squares above about 1.2 mm for phones to read it."));
if (style != "raised") echo(str("INFO: Two colours: change filament at ", round((plate_t - code_h) * 100) / 100, " mm so the squares come out dark."));
`},
{
  id: 'bento-tray', cat: 'org', name: 'Bento Tray',
  desc: 'Parametric tray with rows of cells, rounded scoop bottoms and an optional stacking lip.',
  scad: `/* [Tray] */
width = 160; // [40:1:400] Width (mm)
depth = 110; // [40:1:400] Depth (mm)
height = 35; // [10:1:150] Height (mm)
rows = 2; // [1:1:5] Rows
cells_1 = 3; // [1:1:8] Cells in row 1 (front)
cells_2 = 2; // [1:1:8] Cells in row 2
cells_3 = 4; // [1:1:8] Cells in row 3
cells_4 = 2; // [1:1:8] Cells in row 4
cells_5 = 3; // [1:1:8] Cells in row 5
row_split = "even"; // [even:Even rows, front:Front row bigger, back:Back row bigger]

/* [Walls] */
wall = 1.6; // [0.8:0.2:5] Outer wall (mm)
divider = 1.2; // [0.6:0.2:4] Divider walls (mm)
floor_t = 1.2; // [0.6:0.2:4] Floor (mm)
outer_r = 6; // [0:0.5:30] Outer corner radius (mm)
scoop = 8; // [0:0.5:30] Rounded cell bottoms (mm; scoops things out easily)
divider_drop = 0; // [0:1:100] Lower the dividers by (mm)
stack_lip = false; // Stacking lip under the tray

/* [Hidden] */
$fn = 40;
include <BOSL2/std.scad>
counts = [cells_1, cells_2, cells_3, cells_4, cells_5];
inner_w = width - 2 * wall;
inner_d = depth - 2 * wall;
weights = [for (r = [0 : rows - 1]) row_split == "front" ? (r == 0 ? 1.6 : 1) : row_split == "back" ? (r == rows - 1 ? 1.6 : 1) : 1];
total = sum(weights);
row_d = [for (r = [0 : rows - 1]) (inner_d - (rows - 1) * divider) * weights[r] / total];
row_y = [for (r = [0 : rows - 1]) -inner_d / 2 + sum([for (k = [0 : r]) row_d[k]]) - row_d[r] + r * divider];
module cell(w, d) {
  r = min(scoop, w / 2 - 0.01, d / 2 - 0.01, height - floor_t - 0.01);
  cr = min(outer_r > 0 ? max(outer_r - wall, 1) : 1, w / 2 - 0.01, d / 2 - 0.01);
  // rounded bottom and corners: hull of four balls at the bottom and four posts going up
  if (r > 0.2) hull() for (x = [r, w - r], y = [r, d - r]) translate([x, y, r]) { sphere(r = r); cylinder(r = r, h = height); }
  else cube([w, d, height]);
}
difference() {
  cuboid([width, depth, height], rounding = min(outer_r, width / 2 - 0.1, depth / 2 - 0.1), edges = "Z", anchor = BOTTOM);
  for (r = [0 : rows - 1]) {
    n = counts[r];
    cw = (inner_w - (n - 1) * divider) / n;
    for (c = [0 : n - 1]) translate([-inner_w / 2 + c * (cw + divider), row_y[r], floor_t]) cell(cw, row_d[r]);
  }
  if (divider_drop > 0) translate([-inner_w / 2, -inner_d / 2, height - divider_drop]) cube([inner_w, inner_d, divider_drop + 1]);
  if (stack_lip) difference() {
    translate([0, 0, -0.01]) cuboid([width + 2, depth + 2, 2.4], anchor = BOTTOM);
    translate([0, 0, -1]) cuboid([width - 2 * wall - 0.6, depth - 2 * wall - 0.6, 5], rounding = max(0.5, outer_r - wall - 0.3), edges = "Z", anchor = BOTTOM);
  }
}
echo(str("INFO: ", sum([for (r = [0 : rows - 1]) counts[r]]), " cells in ", rows, " rows. Cell depth ", height - floor_t, " mm."));
if (stack_lip) echo("INFO: The lip under the tray sits inside another tray's rim, so trays stack.");
`},
{
  id: 'photo-frame', cat: 'house', name: 'Photo Frame',
  desc: 'Frame for Instax, Polaroid or prints with a slide-in slot, a plug-in stand or a hanging notch, and a caption.',
  scad: `/* [Photo] */
photo = "instax_mini"; // [instax_mini:Instax Mini (54 × 86), instax_square:Instax Square (72 × 86), instax_wide:Instax Wide (108 × 86), polaroid:Polaroid (88 × 107), p4x6:Print 4 × 6 in (102 × 152), p5x7:Print 5 × 7 in (127 × 178), custom:Custom size]
custom_w = 60; // [20:1:300] Custom photo width (mm)
custom_h = 90; // [20:1:300] Custom photo height (mm)
landscape = false; // Landscape (turn the frame on its side)
overlap = 4; // [1:0.5:15] Frame covers the photo edge by (mm)

/* [Frame] */
border = 10; // [3:0.5:40] Border width (mm)
frame_t = 6; // [4:0.5:15] Frame thickness (mm)
corner_r = 4; // [0:0.5:20] Corner radius (mm)
style = "stand"; // [stand:Stands on a desk, hang:Hangs on a nail, both:Both]
stand_angle = 15; // [5:1:30] Lean back (degrees)
caption = ""; // Text on the bottom border (leave empty for none)
caption_size = 5; // [2:0.5:12] Text height (mm)
font = "archivo"; // [${FONT_OPTS}] Font

/* [Hidden] */
$fn = 48;
${FONT_TABLE}
sizes = [["instax_mini", 54, 86], ["instax_square", 72, 86], ["instax_wide", 108, 86], ["polaroid", 88, 107], ["p4x6", 101.6, 152.4], ["p5x7", 127, 177.8]];
row = [for (s = sizes) if (s[0] == photo) s];
pw0 = photo == "custom" ? custom_w : row[0][1];
ph0 = photo == "custom" ? custom_h : row[0][2];
pw = landscape ? max(pw0, ph0) : min(pw0, ph0);
ph = landscape ? min(pw0, ph0) : max(pw0, ph0);
slot_t = 1.2;              // photo slot thickness
fw = pw + 2 * border;
fh = ph + 2 * border;
win_w = pw - 2 * overlap;
win_h = ph - 2 * overlap;
back_t = frame_t - 1.2 - slot_t;
module rr(w, h, r) offset(r = min(r, w / 2 - 0.01, h / 2 - 0.01)) square([w - 2 * min(r, w / 2 - 0.01, h / 2 - 0.01), h - 2 * min(r, w / 2 - 0.01, h / 2 - 0.01)], center = true);
// lying face down: front face on the bed (z = 0), back facing up; the photo slides in from the top edge (+y)
difference() {
  linear_extrude(frame_t) rr(fw, fh, corner_r);
  // window
  translate([0, 0, -1]) linear_extrude(1.2 + 1.01) rr(win_w, win_h, 1.5);
  // photo slot, open at the top edge
  translate([-(pw + 0.8) / 2, -(ph + 0.8) / 2, 1.2]) cube([pw + 0.8, ph + 0.8 + border + 1, slot_t]);
  // a thumb notch on the back to push the photo out
  translate([0, fh / 2, 1.2]) scale([1, 0.6, 1]) cylinder(r = 10, h = frame_t);
  if (caption != "") translate([0, -fh / 2 + border / 2, -0.01]) mirror([1, 0, 0]) linear_extrude(0.6) text(caption, size = caption_size, font = font_name(font), halign = "center", valign = "center",
    direction = has_arabic(caption) ? "rtl" : "ltr", script = has_arabic(caption) ? "arabic" : "latin");
  if (style != "hang") translate([-1.65, tab0 - 0.15, frame_t - 2.6]) cube([3.3, tab1 - tab0 + 0.3, 3]);
  if (style != "stand") translate([0, fh / 2 - border - 4, frame_t - 3]) hull() { cylinder(d = 4, h = 4); translate([0, -4, 0]) cylinder(d = 7, h = 4); }
}
// stand: a separate flat leg whose tab plugs into a pocket on the back; its long edge rests on the desk
leg_L = fh * 0.45;
tab0 = -fh / 2 + border * 0.6;
tab1 = tab0 + min(leg_L * 0.5, 30);
module leg2d() {
  s1 = fh * 0.38;
  C = [-fh / 2 - s1 * sin(stand_angle), s1 * cos(stand_angle)];
  D = [-fh / 2 - frame_t * tan(stand_angle), frame_t];
  union() {
    polygon([[tab0 - 2, frame_t], [-fh / 2 + leg_L, frame_t], C, D]);
    translate([tab0, frame_t - 2.5]) square([tab1 - tab0, 2.6]);
  }
}
if (style != "hang") {
  translate([fw / 2 + 12 + fh / 2, 0, 0]) rotate(90) linear_extrude(3) leg2d();
}
echo(str("INFO: Frame ", round(fw), " × ", round(fh), " mm for a ", pw0, " × ", ph0, " mm photo. Print face down; the photo slides in from the top."));
if (style != "hang") echo("INFO: Push the leg's tab into the pocket on the back; the frame then leans back on the leg.");
`},
{
  id: 'dice-set', cat: 'toys', name: 'Polyhedral Dice',
  desc: 'd4, d6, d8, d10, d12 and d20 with engraved numbers and rounded edges, one at a time or the whole set.',
  scad: `/* [Dice] */
die = "d20"; // [d4:d4 (tetrahedron), d6:d6 (cube), d8:d8 (octahedron), d10:d10 (trapezohedron), d12:d12 (dodecahedron), d20:d20 (icosahedron), set:All six]
size = 20; // [10:1:40] Size across (mm)
rounding = 0.6; // [0:0.1:3] Edge rounding (mm)
number_depth = 0.6; // [0.2:0.1:1.5] Number depth (mm)
number_scale = 0.4; // [0.2:0.05:0.7] Number size (fraction of the face)
font = "sans"; // [${FONT_OPTS}] Font

/* [Hidden] */
$fn = 24;
include <BOSL2/std.scad>
include <BOSL2/polyhedra.scad>
${FONT_TABLE}
// d6 numbering with opposite faces adding up to 7
names = ["d4", "d6", "d8", "d10", "d12", "d20"];
function shape(d) = d == "d4" ? "tetrahedron" : d == "d6" ? "cube" : d == "d8" ? "octahedron" : d == "d12" ? "dodecahedron" : "icosahedron";
module die(d) {
  n = d == "d4" ? 4 : d == "d6" ? 6 : d == "d8" ? 8 : d == "d10" ? 10 : d == "d12" ? 12 : 20;
  fs = size * number_scale * (d == "d4" ? 0.75 : d == "d20" ? 0.6 : d == "d12" ? 0.75 : d == "d10" ? 0.55 : 1);
  module label() {
    num = $faceindex + 1;
    t = str(d == "d10" ? $faceindex : num);
    translate([0, 0, -number_depth]) linear_extrude(number_depth + 1) {
      text(t, size = fs, font = font_name(font), halign = "center", valign = "center");
      if (t == "6" || t == "9") translate([0, -fs * 0.62]) square([fs * 0.5, fs * 0.08], center = true);
    }
  }
  difference() {
    if (d == "d10") regular_polyhedron("trapezohedron", faces = 10, side = size * 0.48, h = size * 0.45, rounding = rounding, anchor = BOTTOM, facedown = true);
    else regular_polyhedron(shape(d), mr = size / 2, rounding = rounding, anchor = BOTTOM, facedown = true);
    if (d == "d10") regular_polyhedron("trapezohedron", faces = 10, side = size * 0.48, h = size * 0.45, anchor = BOTTOM, facedown = true, draw = false) label();
    else regular_polyhedron(shape(d), mr = size / 2, anchor = BOTTOM, facedown = true, draw = false) label();
  }
}
if (die == "set") for (i = [0 : 5]) translate([(i % 3) * size * 1.6, floor(i / 3) * size * 1.6, 0]) die(names[i]);
else die(die);
echo("INFO: Print each die on its flat face, no supports. Paint the numbers or fill them with wax crayon for contrast.");
`},
{
  id: 'spin-ornament', cat: 'toys', name: 'Spinning Ornament',
  desc: 'Holiday ornament with a centre disc that spins on print-in-place pins: circle, star, tree, heart or snowflake.',
  scad: `/* [Ornament] */
shape = "circle"; // [circle:Circle, star:Star, tree:Tree, heart:Heart, snowflake:Snowflake ring]
size = 70; // [35:1:150] Size (mm)
thickness = 4; // [3:0.5:8] Thickness (mm)
rim = 4; // [2.5:0.5:10] Outer ring width (mm)

/* [Spinner] */
spinner = true; // Centre disc spins inside the ring (prints in place)
text_front = "2026"; // Text on the spinning disc (leave empty for none)
text_size = 9; // [3:0.5:25] Text height (mm)
gap = 0.5; // [0.3:0.05:1] Gap around the spinner (mm)
font = "archivo"; // [${FONT_OPTS}] Font

/* [Hidden] */
$fn = 72;
${FONT_TABLE}
R = size / 2;
in_r = R - rim;
disc_r = in_r - 1.6 - gap;
module star2d(r) polygon([for (k = [0 : 9]) let(a = 90 + k * 36, rr = (k % 2 ? 0.45 : 1) * r) [rr * cos(a), rr * sin(a)]]);
module heart2d(r) scale(r / 10) translate([0, -1.6]) union() { rotate(45) square(11, center = true); translate([-3.9, 3.9]) circle(r = 5.5); translate([3.9, 3.9]) circle(r = 5.5); }
module tree2d(r) union() { for (k = [0 : 2]) translate([0, -r * 0.55 + k * r * 0.45]) polygon([[-r * (0.95 - k * 0.22), 0], [r * (0.95 - k * 0.22), 0], [0, r * 0.7]]); translate([-r * 0.14, -r * 0.85]) square([r * 0.28, r * 0.32]); }
module snow2d(r) union() { circle(r = r); for (a = [0 : 60 : 359]) rotate(a) translate([r * 0.92, 0]) circle(r = r * 0.14); }
module outer2d() {
  if (shape == "star") offset(r = 1.5) star2d(R * 1.15);
  else if (shape == "heart") heart2d(R * 1.05);
  else if (shape == "tree") offset(r = 1.2) tree2d(R * 1.1);
  else if (shape == "snowflake") snow2d(R * 0.92);
  else circle(r = R);
}
z_mid = thickness / 2;
module axle_cone() cylinder(r1 = 1.6, r2 = 0.6, h = 1.6 + gap + 0.8);   // points inward
difference() {
  union() {
    linear_extrude(thickness) difference() { outer2d(); if (spinner) circle(r = in_r); }
    // hanger
    translate([0, R + 2.5, 0]) difference() { cylinder(r = 4, h = thickness); translate([0, 0, -1]) cylinder(r = 2, h = thickness + 2); }
    translate([-2, R - 1, 0]) cube([4, 3.6, thickness]);
    // bearing pads inside the ring with the cone axles (top and bottom)
    if (spinner) for (s = [-1, 1]) {
      translate([0, s * (in_r - 0.8), z_mid]) cube([6, 1.62, thickness], center = true);
      translate([0, s * (in_r - 1.6), z_mid]) rotate([s > 0 ? 90 : -90, 0, 0]) axle_cone();
    }
  }
}
if (!spinner && text_front != "") translate([0, 0, thickness - 0.01]) linear_extrude(1) text(text_front, size = text_size, font = font_name(font), halign = "center", valign = "center",
  direction = has_arabic(text_front) ? "rtl" : "ltr", script = has_arabic(text_front) ? "arabic" : "latin");
if (spinner) difference() {
  union() {
    cylinder(r = disc_r, h = thickness);
    if (text_front != "") translate([0, 0, thickness - 0.01]) linear_extrude(1) text(text_front, size = text_size, font = font_name(font), halign = "center", valign = "center",
      direction = has_arabic(text_front) ? "rtl" : "ltr", script = has_arabic(text_front) ? "arabic" : "latin");
  }
  // cone sockets with clearance
  for (s = [-1, 1]) translate([0, s * (in_r - 1.6), z_mid]) rotate([s > 0 ? 90 : -90, 0, 0]) translate([0, 0, -0.01]) cylinder(r1 = 1.6 + gap, r2 = 0.6 + gap, h = 1.6 + gap + 0.8 + gap);
}
echo("INFO: Prints flat in one piece; the centre disc spins on two cone pins. Free it with a gentle twist after printing.");
`},
{
  id: 'vase', cat: 'house', name: 'Vase',
  desc: 'Twisted, rippled or faceted vase with a belly: solid for spiral vase mode, or hollow with a wall.',
  scad: `/* [Shape] */
height = 150; // [30:1:400] Height (mm)
base_d = 70; // [20:1:300] Base diameter (mm)
top_d = 90; // [10:1:300] Top diameter (mm)
belly = 25; // [-40:1:80] Belly bulge (mm; negative pinches the waist)
belly_at = 0.4; // [0.1:0.05:0.9] Belly height (fraction)
sides = 0; // [0:1:12] Flat sides (0 = round)
waves = 9; // [0:1:40] Ripples around
wave_depth = 3; // [0:0.5:20] Ripple depth (mm)
twist = 90; // [-720:5:720] Twist bottom to top (degrees)

/* [Print] */
mode = "vase"; // [vase:Solid for spiral vase mode, hollow:Hollow with a wall]
wall = 1.6; // [0.8:0.2:5] Wall (hollow mode, mm)
floor_t = 1.6; // [0.8:0.2:6] Floor (hollow mode, mm)
detail = 2; // [1:1:4] Smoothness

/* [Hidden] */
steps_z = 40 * detail;
steps_a = (sides > 0 ? sides * 8 : 64) * detail;
function bulge_u(t) = t < belly_at ? 0.5 * t / belly_at : 0.5 + 0.5 * (t - belly_at) / (1 - belly_at);
function prof(t) = base_d / 2 + (top_d - base_d) / 2 * t + belly * sin(180 * bulge_u(t));
function polyr(a) = sides > 0 ? cos(180 / sides) / cos((a % (360 / sides)) - 180 / sides) : 1;
function rad(t, a, inset) = max(1, (prof(t) * polyr(a) + (waves > 0 ? wave_depth / 2 * cos(waves * a) : 0)) - inset);
function pt(i, j, inset, z0, z1) = let(t = i / steps_z, a = j * 360 / steps_a, r = rad(t, a, inset), tw = twist * t) [r * cos(a + tw), r * sin(a + tw), z0 + t * (z1 - z0)];
module solid(inset, z0, z1) {
  pts = concat([for (i = [0 : steps_z], j = [0 : steps_a - 1]) pt(i, j, inset, z0, z1)], [[0, 0, z0], [0, 0, z1]]);
  nb = len(pts) - 2;
  faces = concat(
    [for (i = [0 : steps_z - 1], j = [0 : steps_a - 1]) let(a = i * steps_a + j, b = i * steps_a + (j + 1) % steps_a, c = a + steps_a, d = b + steps_a) [a, c, d, b]],
    [for (j = [0 : steps_a - 1]) [nb, j, (j + 1) % steps_a]],
    [for (j = [0 : steps_a - 1]) [nb + 1, steps_z * steps_a + (j + 1) % steps_a, steps_z * steps_a + j]]);
  polyhedron(pts, faces, convexity = 6);
}
if (mode == "vase") solid(0, 0, height);
else difference() { solid(0, 0, height); solid(wall, floor_t, height + 0.5); }
echo(str("INFO: ", mode == "vase" ? "Slice with spiral vase mode on (one wall, no top). " : "", "Widest at about ", round(2 * max([for (i = [0 : 20]) prof(i / 20)]) + wave_depth), " mm."));
`},
{
  id: 'lantern', cat: 'house', name: 'Lantern / Lamp Shade',
  desc: 'Patterned lantern for tea lights or LED pucks: honeycomb, circles, stars, slots or diamonds.',
  scad: `/* [Lantern] */
shape = "round"; // [round:Round, hex:Hexagon, square:Square]
diameter = 80; // [50:1:200] Outside diameter (mm)
height = 100; // [40:1:250] Height (mm)
wall = 1.6; // [1:0.2:4] Wall (mm)
pattern = "hex"; // [hex:Honeycomb, circles:Circles, stars:Stars, slots:Vertical slots, diamonds:Diamonds]
hole = 8; // [3:0.5:25] Hole size (mm)
spacing = 3; // [1.2:0.2:10] Bar width between holes (mm)
top_open = true; // Open top (lets the heat out)

/* [Base] */
light = "tealight"; // [tealight:Tea light (39 mm), led:LED tea light (38 mm), puck:LED puck (60 mm), none:Plain floor]
base_h = 10; // [3:0.5:30] Solid band at the bottom (mm)
rim_h = 6; // [0:0.5:30] Solid band at the top (mm)

/* [Hidden] */
$fn = 64;
sides = shape == "hex" ? 6 : shape == "square" ? 4 : 96;
R = diameter / 2;
floor_t = 2;
seat_d = light == "tealight" ? 39.6 : light == "led" ? 38.6 : light == "puck" ? 60.6 : 0;
pitch = hole + spacing;
band = height - base_h - rim_h;
rows = max(1, floor(band / (pitch * 0.87)));
circum = 2 * PI * R;
cols = max(3, floor(circum / pitch));
module hole2d() {
  if (pattern == "hex") circle(d = hole, $fn = 6);
  else if (pattern == "circles") circle(d = hole, $fn = 24);
  else if (pattern == "stars") polygon([for (k = [0 : 9]) let(a = 90 + k * 36, r = (k % 2 ? 0.22 : 0.55) * hole) [r * cos(a), r * sin(a)]]);
  else if (pattern == "diamonds") rotate(45) square(hole * 0.75, center = true);
  else square([hole * 0.45, pitch * 0.87 - spacing], center = true);
}
module body() rotate(sides == 4 ? 45 : 0) cylinder(r = R / (sides == 96 ? 1 : 1), h = height, $fn = sides);
difference() {
  body();
  // inside
  translate([0, 0, floor_t]) rotate(sides == 4 ? 45 : 0) cylinder(r = R - wall / cos(180 / sides), h = height + (top_open ? 1 : -floor_t - 1.5), $fn = sides);
  // light seat
  if (seat_d > 0) translate([0, 0, floor_t - 0.6]) cylinder(d = seat_d, h = 2);
  // pattern through the wall
  for (r = [0 : rows - 1], c = [0 : cols - 1]) {
    a = (c + (r % 2) * 0.5) * 360 / cols;
    z = base_h + (r + 0.5) * band / rows;
    if (pattern != "slots" || r == 0) rotate(a) translate([R - wall * 2, 0, pattern == "slots" ? base_h + band / 2 : z]) rotate([0, 90, 0]) linear_extrude(wall * 4)
      if (pattern == "slots") square([band - 2, hole * 0.45], center = true); else rotate(90) hole2d();
  }
}
echo(str("INFO: ", rows * cols, " openings. ", light == "tealight" ? "Use LED tea lights, or real candles only with the top open and under supervision." : "Sized for battery LED lights."));
`},
{
  id: 'filament-swatch', cat: 'shop', name: 'Filament Swatch',
  desc: 'Sample card with material, brand, colour and temperatures, plus 0.2–1.0 mm steps to judge colour and translucency.',
  scad: `/* [Card] */
material = "PLA"; // Material
brand = "Brand"; // Brand
colour = "Galaxy Black"; // Colour name
temps = "210 / 60 °C"; // Nozzle / bed temperature
width = 75; // [40:1:120] Width (mm)
height = 40; // [25:1:80] Height (mm)
thickness = 3; // [1.6:0.2:5] Thickness (mm)
steps = true; // Thickness steps (0.2 … 1.0 mm) to see translucency
hole = true; // Hole for a ring
text_style = "engraved"; // [engraved:Engraved, raised:Raised]
font = "sans"; // [${FONT_OPTS}] Font

/* [Hidden] */
$fn = 40;
${FONT_TABLE}
r = 3;
module card2d() offset(r = r) square([width - 2 * r, height - 2 * r]);
lines = [[material, 6.5], [brand, 4.2], [colour, 4.2], [temps, 3.6]];
module text2d() for (k = [0 : 3]) if (lines[k][0] != "") translate([hole ? 13 : 4, height - 6 - k * (height - 20) / 3]) text(lines[k][0], size = lines[k][1], font = font_name(font), valign = "center",
  direction = has_arabic(lines[k][0]) ? "rtl" : "ltr", script = has_arabic(lines[k][0]) ? "arabic" : "latin");
step_w = 7;
difference() {
  linear_extrude(thickness) card2d();
  if (hole) translate([6, height / 2, -1]) cylinder(d = 5, h = thickness + 2);
  if (text_style == "engraved") translate([0, 0, thickness - 0.6]) linear_extrude(1) text2d();
  // steps along the right edge: 1.0, 0.8, 0.6, 0.4, 0.2 mm thick
  if (steps) for (k = [0 : 4]) translate([width - (k + 1) * step_w, -1, (5 - k) * 0.2]) cube([step_w + (k == 0 ? 1 : 0), 11, thickness]);
}
if (text_style == "raised") translate([0, 0, thickness - 0.01]) linear_extrude(0.6) text2d();
if (steps) for (k = [0 : 4]) translate([width - (k + 1) * step_w + step_w / 2, 13, thickness - 0.01]) linear_extrude(0.4) text(str((5 - k) * 2 / 10), size = 2.6, font = font_name("sans"), halign = "center");
echo("INFO: The steps on the edge are 1.0 to 0.2 mm thick: hold the card to the light to compare colours and translucency.");
`},
{
  id: 'fit-test', cat: 'shop', name: 'Fit / Clearance Test',
  desc: 'Holes from tight to loose with a matching peg, labelled, to find your printer’s sliding and press fits.',
  scad: `/* [Test] */
kind = "round"; // [round:Round pegs and holes, square:Square pegs and holes, both:Both]
size = 10; // [4:0.5:25] Peg size (mm)
clearances = "0.1,0.15,0.2,0.25,0.3,0.4"; // Clearances to test (mm, comma separated)
thickness = 5; // [2:0.5:15] Plate thickness (mm)
labels = true; // Engrave the clearance under each hole

/* [Hidden] */
$fn = 64;
function split(s, sep = ",", i = 0, cur = "") = i >= len(s) ? (cur == "" ? [] : [cur]) : s[i] == sep ? concat(cur == "" ? [] : [cur], split(s, sep, i + 1, "")) : split(s, sep, i + 1, str(cur, s[i]));
function num(s, i = 0, acc = 0, dec = 0) = i >= len(s) ? acc : s[i] == "." ? num(s, i + 1, acc, 1) : s[i] == " " ? num(s, i + 1, acc, dec) :
  let(d = ord(s[i]) - 48) (d < 0 || d > 9) ? acc : dec > 0 ? num(s, i + 1, acc + d / pow(10, dec), dec + 1) : num(s, i + 1, acc * 10 + d, 0);
cl = [for (t = split(clearances)) num(t)];
n = len(cl);
kinds = kind == "both" ? ["round", "square"] : [kind];
pitch = size + 7;
W = n * pitch + 4;
module plate(k) difference() {
  translate([0, 0, 0]) cube([W, size + 14, thickness]);
  for (i = [0 : n - 1]) {
    s = size + 2 * cl[i];
    translate([4 + i * pitch + size / 2, 5 + size / 2, -1]) if (k == "round") cylinder(d = s, h = thickness + 2); else translate([-s / 2, -s / 2, 0]) cube([s, s, thickness + 2]);
    if (labels) translate([4 + i * pitch + size / 2, size + 8.5, thickness - 0.6]) linear_extrude(1) text(str(cl[i]), size = 3, font = "Liberation Sans:style=Bold", halign = "center");
  }
}
for (j = [0 : len(kinds) - 1]) translate([0, j * (size + 18), 0]) {
  plate(kinds[j]);
  // the peg, printed standing beside the plate
  translate([W + 4 + size / 2, 5 + size / 2, 0]) if (kinds[j] == "round") cylinder(d = size, h = thickness * 2); else translate([-size / 2, -size / 2, 0]) cube([size, size, thickness * 2]);
}
echo(str("INFO: Push the peg into each hole: the smallest clearance it slides into is your printer's sliding fit; one step below is a press fit. Testing ", n, " clearances."));
`},
{
  id: 'print-hinge', cat: 'hard', name: 'Print-in-place Hinge',
  desc: 'Two-leaf hinge with knuckles and pin printed in one go, with countersunk screw holes.',
  scad: `/* [Hinge] */
length = 40; // [10:1:200] Length along the pin (mm)
leaf_w = 18; // [5:1:80] Leaf width (mm)
leaf_t = 2.4; // [1.2:0.2:6] Leaf thickness (mm)
knuckles = 5; // [3:2:15] Knuckles (odd number)
knuckle_d = 8; // [4:0.5:20] Knuckle diameter (mm)
pin_d = 3.6; // [1.5:0.1:10] Pin diameter (mm)
clearance = 0.35; // [0.15:0.05:0.8] Clearance (mm)
screw_holes = 2; // [0:1:6] Screw holes per leaf
screw_d = 3.5; // [2:0.5:6] Screw hole diameter (mm)
countersink = true; // Countersink the screw holes

/* [Hidden] */
$fn = 48;
r = knuckle_d / 2;
seg = (length - (knuckles - 1) * clearance) / knuckles;
zc = r;   // pin axis height (prints flat, pin horizontal)
module leaf(side) {
  difference() {
    translate([side > 0 ? r + clearance : -leaf_w - r - clearance, 0, 0]) cube([leaf_w, length, leaf_t]);
    if (screw_holes > 0) for (k = [0 : screw_holes - 1]) {
      y = length * (k + 0.5) / screw_holes;
      x = side * (r + clearance + leaf_w * 0.55);
      translate([x, y, -1]) cylinder(d = screw_d, h = leaf_t + 2);
      if (countersink) translate([x, y, leaf_t - screw_d / 2]) cylinder(d1 = screw_d, d2 = screw_d * 2, h = screw_d / 2 + 0.01);
    }
  }
}
module knuckle_set(odd) for (k = [0 : knuckles - 1]) if ((k % 2 == 0) == odd) {
  y0 = k * (seg + clearance);
  translate([0, y0, zc]) rotate([-90, 0, 0]) cylinder(r = r, h = seg);
}
// leaf A: even knuckles, carries the pin
union() {
  leaf(-1);
  knuckle_set(true);
  // bridge from each knuckle down to the leaf
  for (k = [0 : 2 : knuckles - 1]) translate([-r - clearance - 0.01, k * (seg + clearance), 0]) cube([r + clearance + 0.02, seg, min(leaf_t, zc)]);
  translate([0, 0, zc]) rotate([-90, 0, 0]) cylinder(d = pin_d, h = length);
}
// leaf B: odd knuckles, a hole around the pin
difference() {
  union() {
    leaf(1);
    knuckle_set(false);
    for (k = [1 : 2 : knuckles - 1]) translate([-0.01, k * (seg + clearance), 0]) cube([r + clearance + 0.02, seg, min(leaf_t, zc)]);
  }
  translate([0, -1, zc]) rotate([-90, 0, 0]) cylinder(d = pin_d + 2 * clearance, h = length + 2);
}
echo(str("INFO: Prints in place, flat, no supports. Bend it once after printing to free it. Knuckle length ", round(seg * 10) / 10, " mm."));
`},
{
  id: 'text-ring', cat: 'acc', name: 'Ring with Text',
  desc: 'Finger ring by US or EU size with text engraved or raised around the band.',
  scad: `/* [Ring] */
size_system = "us"; // [us:US / Canada, eu:EU / ISO (inner circumference mm), mm:Inner diameter (mm)]
ring_size = 8; // [3:0.25:16] Size (US), or EU circumference, or diameter
eu_size = 57; // [41:1:76] EU size (inner circumference, mm)
inner_d_mm = 18.2; // [12:0.1:26] Inner diameter (mm)
width = 6; // [2:0.5:20] Band width (mm)
thickness = 1.8; // [1.2:0.1:4] Band thickness (mm)
comfort = true; // Comfort fit (rounded inside)

/* [Text] */
txt = "ALWAYS"; // Text around the outside (leave empty for none)
text_size = 3.6; // [1.5:0.1:12] Text height (mm)
text_style = "engraved"; // [engraved:Engraved, raised:Raised]
spacing = 1.05; // [0.6:0.05:2] Letter spacing
font = "archivo"; // [${FONT_OPTS}] Font

/* [Hidden] */
$fn = 120;
${FONT_TABLE}
id = size_system == "us" ? 11.63 + 0.8128 * ring_size : size_system == "eu" ? eu_size / PI : inner_d_mm;
ri = id / 2;
ro = ri + thickness;
module band() {
  rotate_extrude() translate([ri, 0]) {
    if (comfort) hull() { translate([thickness * 0.45, width / 2]) scale([1, width / thickness * 0.5]) circle(r = thickness * 0.45, $fn = 32); translate([thickness * 0.45, 0]) square([thickness * 0.55, width]); }
    else square([thickness, width]);
  }
}
n = len(txt);
step = text_size * 0.78 * spacing;          // arc length per letter
ang = step / ro * 180 / PI;
module letters(depth, out) for (i = [0 : n - 1]) rotate(90 + ((n - 1) / 2 - i) * ang) translate([ro - (out ? 0.01 : depth), 0, width / 2]) rotate([90, 0, 90])
  linear_extrude(depth + (out ? 0.01 : 1)) text(txt[i], size = text_size, font = font_name(font), halign = "center", valign = "center");
if (txt == "") band();
else if (text_style == "engraved") difference() { band(); letters(0.5, false); }
else union() { band(); letters(0.5, true); }
echo(str("INFO: Inner diameter ", round(id * 100) / 100, " mm (", size_system == "us" ? str("US ", ring_size) : size_system == "eu" ? str("EU ", eu_size) : "custom", "). Print standing on its edge, or flat with a small brim."));
`},
];
