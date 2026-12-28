/**
 * What browsers show as a picture by its name, though not each of them all: Safari alone has HEIC and TIFF. The chat needs
 * this file, so its name does not begin as a part that the worker takes for a large one and does not keep ahead (LARGE in sw.js).
 */
export const PICTURE = /\.(?:png|jpe?g|jfif|gif|webp|avif|bmp|tiff?|hei[cf]|ico|svg)$/i;
