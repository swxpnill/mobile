/** Local dev values (see `src/dev/devWorld.ts`); resolved by metro.config.js and jest. */
declare module 'tonnage-dev-world' {
  const values: Record<string, string>;
  export default values;
}
