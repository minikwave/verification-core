/** Return the canonical synthetic case file including its trailing LF. */
export declare function caseLine(id: string): string;
/** Return the matching public case ID or throw. Does not authenticate payment. */
export declare function checkCase(bytes: Uint8Array): string;
