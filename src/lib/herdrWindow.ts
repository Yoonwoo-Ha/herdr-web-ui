export const HERDR_WINDOW_CHOICES = {
  separate: {
    releasePaneAway: false,
    followHerdrFocus: false,
  },
  alongside: {
    releasePaneAway: true,
    followHerdrFocus: false,
  },
  follow: {
    releasePaneAway: true,
    followHerdrFocus: true,
  },
} as const;

export type HerdrWindowChoice = keyof typeof HERDR_WINDOW_CHOICES;
