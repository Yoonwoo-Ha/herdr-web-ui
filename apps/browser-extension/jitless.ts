/** An extension may make no code of a text, and Chrome notes each try. So the schemas are told not to try, before the first of them is made: this is imported first. */
import * as z from "zod/mini";

z.config({ jitless: true });
