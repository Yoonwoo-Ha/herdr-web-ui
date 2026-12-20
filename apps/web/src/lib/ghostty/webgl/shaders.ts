// Two instanced programs over one unit quad. Coordinates are device pixels from the canvas's top left; colours arrive
// straight (not premultiplied) and are premultiplied here, so the canvas stays see-through where nothing is drawn.
// An instance's y is from the top of its row: the instances of one row slot are `perSlot` in a row, and the slot's place
// on the canvas (its top and height) is read from the `places` texture, so a row that moved is drawn where it is now
// without being written again. A rectangle of height -1 is as tall as its row.

/** per rectangle: x, y, w, h, then r, g, b, a in 0..1 */
export const RECT_FLOATS = 8;
/** per glyph: x, y, w, h, then the atlas slot u, v, uw, vh in pixels, r, g, b, a, and 1 for a colour glyph */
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
layout(location = 2) in vec4 slot;
layout(location = 3) in vec4 colour;
layout(location = 4) in float coloured;
uniform vec2 size;
uniform vec2 atlasSize;
${PLACE}
out vec2 uv;
out vec4 tint;
out float isColour;
void main() {
  vec4 row = place();
  vec2 p = vec2(box.x, box.y + row.x) + corner * box.zw;
  float y = clamp(p.y, row.z, row.w);
  vec2 crop = vec2(0.0, (y - p.y) / max(box.w, 1.0));
  p.y = y;
  gl_Position = vec4(p / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
  uv = (slot.xy + (corner + crop) * slot.zw) / atlasSize;
  tint = colour;
  isColour = coloured;
}`;

// a mask glyph is white on transparent in the atlas: its alpha is the coverage the cell's colour is drawn with; a
// colour glyph (an emoji) keeps its own colours, faded by the colour's alpha (faint, invisible)
export const GLYPH_FRAGMENT = `${HEADER}
uniform sampler2D atlas;
in vec2 uv;
in vec4 tint;
in float isColour;
out vec4 outColour;
void main() {
  vec4 texel = texture(atlas, uv);
  outColour = isColour > 0.5 ? texel * tint.a : vec4(tint.rgb, 1.0) * (texel.a * tint.a);
}`;
