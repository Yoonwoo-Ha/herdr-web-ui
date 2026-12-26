import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { t } from "../words.ts";
import { OverScreen } from "./over.tsx";

const useForm = later(() => import("../new.tsx"));

/** Where new work begins, over the screen it was asked for from. */
export const NewScreen = (props: ScreenProps & { open: boolean }) => <OverScreen part={useForm} open={props.open} label={t.newWork}>{({ NewWork }) => <NewWork {...props} />}</OverScreen>;
