### Fixed
- On Windows with herdr 1, New work in the new screens starts the agent every time. Often the new terminal opened with
  nothing in it and an error, as Ovis asked about its shell before that was running.
- On Windows, the first message you write in New work now goes to the agent as it starts, from PowerShell too. It used
  to stay behind as not delivered.
- On Windows, making a file under the name of another file now says that something of this name is there already.
