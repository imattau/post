const noop = async () => undefined;

export const constants = {};
export const access = noop;
export const mkdir = noop;
export const open = noop;
export const readFile = noop;
export const rename = noop;
export const stat = noop;
export const unlink = noop;
export const join = (...parts: string[]) => parts.join("/");

const emptyModule = {};
export default emptyModule;
