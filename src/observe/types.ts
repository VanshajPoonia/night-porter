export type Unavailable = { available: false; reason: string };
export type Available<T> = ({ available: true } & T) | Unavailable;
