### Fixed
- Grok, Gemini, Gajae Code and omp up to 19.2 carry out the command that you sent, or none. Before, a
  name that they do not have could run another one: `/save` in Grok turned on `/always-approve`, with
  no more questions before it acts.
- A message to an OpenCode 1 that is at work goes in. Before, it stayed in the input line.
- A message to Grok that ends in a word like `/app` arrives as you wrote it. Before, Grok could make
  one of its commands of that word: "What is in /app" became "What is in /always-approve".
