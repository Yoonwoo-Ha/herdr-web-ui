### Fixed
- On the GPU (WebGL2) terminal renderer, italic letters are no longer cut at their cell's edge: the
  ascender of an italic d leans over the next cell as it does with page text (DOM), so it no longer
  reads as an a.
