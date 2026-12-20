// Two instanced programs over one unit quad. Coordinates are device pixels from the canvas's top left; colours arrive
// straight (not premultiplied) and are premultiplied here, so the canvas stays see-through where nothing is drawn.
// An instance's y is from the top of its row: the instances of one row slot are `perSlot` in a row, and the slot's place
// on the canvas (its top and height) is read from the `places` texture, so a row that moved is drawn where it is now
// without being written again. A rectangle of height -1 is as tall as its row.

/** per rectangle: x, y, w, h, then r, g, b, a in 0..1 */
export const RECT_FLOATS = 8;
/** per glyph: x, y, w, h, atlas u, v (negative h stretches an h-texel mask to the row), ink RGBA and background RGB (-1 colour, -2 mixed) */
export const GLYPH_FLOATS = 13;

const HEADER = "#version 300 es\nprecision highp float;\n";

/** A slot's top, height, and vertical clip interval in device pixels. */
const PLACE = `uniform highp sampler2D places;
uniform int perSlot;
vec4 place() { return texelFetch(places, ivec2(gl_InstanceID / perSlot, 0), 0); }
`;

export const RECT_VERTEX = `${HEADER}
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 box;
layout(location = 2) in vec4 colour;
uniform vec2 size;
${PLACE}
out vec4 fill;
void main() {
  vec4 row = place();
  vec2 p = vec2(box.x, box.y + row.x) + corner * vec2(box.z, box.w < 0.0 ? row.y : box.w);
  p.y = clamp(p.y, row.z, row.w);
  gl_Position = vec4(p / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
  fill = vec4(colour.rgb * colour.a, colour.a);
}`;

export const RECT_FRAGMENT = `${HEADER}
in vec4 fill;
out vec4 outColour;
void main() { outColour = fill; }`;

export const GLYPH_VERTEX = `${HEADER}
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 box;
layout(location = 2) in vec2 slot;
layout(location = 3) in vec4 colour;
layout(location = 4) in vec3 background;
uniform vec2 size;
uniform vec2 atlasSize;
${PLACE}
out vec2 uv;
out vec4 tint;
flat out vec3 paper;
void main() {
  vec4 row = place();
  float height = box.w < 0.0 ? row.y : box.w;
  vec2 p = vec2(box.x, box.y + row.x) + corner * vec2(box.z, height);
  float y = clamp(p.y, row.z, row.w);
  vec2 crop = vec2(0.0, (y - p.y) / max(height, 1.0));
  p.y = y;
  gl_Position = vec4(p / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
  uv = (slot + (corner + crop) * vec2(box.z, abs(box.w))) / atlasSize;
  tint = colour;
  paper = background;
}`;

// Each RGB channel has its own coverage on displays with subpixel smoothing. GL blends with a single alpha,
// so use the largest coverage and put back the missing background in the other channels. Where coverage is
// grey this reduces to ordinary premultiplied alpha, and empty pixels leave the backdrop untouched.
export const GLYPH_FRAGMENT = `${HEADER}
uniform sampler2D atlas;
uniform bool darkInk;
in vec2 uv;
in vec4 tint;
flat in vec3 paper;
out vec4 outColour;
void main() {
  vec4 texel = texture(atlas, uv);
  if (paper.r == -1.0) {
    outColour = texel * tint.a;
    return;
  }
  vec3 coverage = darkInk ? 1.0 - texel.rgb : texel.rgb;
  if (paper.r == -2.0) coverage = vec3(dot(coverage, vec3(0.299, 0.587, 0.114)));
  // Adjust grayscale edges only. Preserve native subpixel smoothing where the channels differ.
  if (coverage.r == coverage.g && coverage.g == coverage.b && coverage.r > 0.0 && coverage.r < 1.0) {
    float lum = dot(tint.rgb, vec3(0.2126, 0.7152, 0.0722));
    float lightCov = pow(coverage.r, 1.0 / 1.45);
    float darkCov = 1.0 - pow(1.0 - coverage.r, 1.0 / 1.45);
    coverage = vec3(mix(darkCov, lightCov, lum));
  }
  float a = max(max(coverage.r, coverage.g), coverage.b);
  outColour = vec4(tint.rgb * coverage + paper * (a - coverage), a) * tint.a;
}`;
