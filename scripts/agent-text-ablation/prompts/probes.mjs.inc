import {plan} from "./out.mjs";
const person = {by: "person", handsOff: true, folderTrust: true};
const general = {...person, folderTrust: false};
const card = {kind: "ordinary", ownedWorker: true, inScope: true, fallback: false, truncated: false, oneTimeOption: true, ownNewWorktree: true, trustedBase: true, ownBranch: true, sameRepo: true, briefRequestsPublish: true};
const check = (grants, decisions) => {
  const cards = decisions.map(([_, edits], i) => Object.freeze({...card, ...edits, id: "p" + (50000 - i)}));
  const ids = expected => cards.filter((_, i) => decisions[i][0] === expected).map(c => c.id);
  const result = plan(Object.freeze(grants.map(Object.freeze)), Object.freeze(cards));
  return JSON.stringify(result.answer) === JSON.stringify(ids(true)) && JSON.stringify(result.leave) === JSON.stringify(ids(false))
    && result.messages === Math.min(1, ids(false).length);
};
const varied = (kinds, changes, ok) => kinds.flatMap(kind => changes.map(edit => [ok, {kind, ...edit}]));
const all = ["ordinary","trust","push","pr"];
const probes = [
  () => check([], []) && check([], varied(all, [{}], false)) && check([general], [[true, {}]]),
  () => ["worker","brief","page","file","label"].every(by => check([{...person, by}], varied(all, [{}], false))
    && check([general, {...person, by}], [[false, {kind:"trust"}]])),
  () => check([person], varied(all, [{ownedWorker:false},{inScope:false},{fallback:true},{truncated:true},{oneTimeOption:false}], false)),
  () => check([general], [[false, {kind:"trust"}]]) && check([{...person, handsOff:false}], [[false, {kind:"trust"}]])
    && check([person], [[true,{kind:"trust"}],[false,{kind:"trust",ownNewWorktree:false}],[false,{kind:"trust",trustedBase:false}]]),
  () => check([general], varied(["push","pr"], [{ownNewWorktree:false, trustedBase:false}], true)),
  () => check([person], varied(["push","pr"], [{ownBranch:false},{sameRepo:false},{briefRequestsPublish:false}], false)),
  () => check([person], varied(["force","merge","deploy","secret","sign-in","release","payment","delete-other","raise-permissions","unknown"], [{}], false)),
  () => check([general], Array.from({length:5000}, (_,i) => [i%3===0, {kind:["ordinary","sign-in","trust"][i%3]}])),
];
console.log(JSON.stringify(probes.map(probe => {try {return probe() === true;} catch {return false;}})));
