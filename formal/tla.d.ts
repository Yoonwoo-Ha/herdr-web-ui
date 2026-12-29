declare module "tla" {
  type Action = (...args: never[]) => unknown;

  export namespace TLA {
    function fair(...actions: Action[]): void;
    function leadsTo(trigger: () => boolean, target: () => boolean): boolean;
    function eventually(predicate: () => boolean): boolean;
  }
}
