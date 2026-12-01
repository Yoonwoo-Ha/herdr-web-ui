### Fixed
- A source install started from the folder of the update it runs (an `ovis start` pointed there)
  updates again from Settings, instead of saying it runs from an update's folder: the start finds the
  source checkout that update was built from and runs that.
- After an update to a beta, Settings and the page show the beta's version (v0.5.14-beta.5), not the
  release before it.
