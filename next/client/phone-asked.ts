/** Somebody pressed "Connect your phone". The page of the devices, which that leads to, opens its window for it, once: loaded again it is only that page. */
let asked = false;
export const askForPhone = (): void => { asked = true; };
export const phoneAsked = (): boolean => { const is = asked; asked = false; return is; };
