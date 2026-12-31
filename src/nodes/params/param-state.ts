// One record of param values, checked against a table of descriptors.
// The instrument that owns the state says how each param reaches its audio engine.

type ParamPresentation<T> = {
  readonly label?: string;
  /** Readout for a value; `sampleDurationSeconds` is for params stored as fractions of the sample. */
  readonly format?: (value: T, sampleDurationSeconds: number) => string;
};

export type NumberParamDescriptor = ParamPresentation<number> & {
  readonly kind: 'number';
  /** Range the engine accepts. Values outside it are clamped. */
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  /**
   * Control taper: `value = min + (max - min) * position ** curve`, position in [0, 1].
   * 1 (default) = linear, >1 = finer control near min, <1 = finer control near max.
   */
  readonly curve?: number;
  /** Snap increment for UI controls. Not enforced. */
  readonly step?: number;
  /** Suggested values for a stepped UI control (e.g. pitch ratios). Not enforced. */
  readonly allowedValues?: readonly number[];
};

export type BooleanParamDescriptor = ParamPresentation<boolean> & {
  readonly kind: 'boolean';
  readonly defaultValue: boolean;
};

/** One of a fixed list of values. */
export type ChoiceParamDescriptor<T extends string = string> = ParamPresentation<string> & {
  readonly kind: 'choice';
  /** Every value the engine accepts. Others are ignored. */
  readonly options: readonly T[];
  readonly defaultValue: T;
};

export type ParamDescriptor =
  | NumberParamDescriptor
  | BooleanParamDescriptor
  | ChoiceParamDescriptor;
type ParamDescriptors = Record<string, ParamDescriptor>;

export type ParamValues<D extends ParamDescriptors> = {
  [K in keyof D]: D[K]['defaultValue'];
};

/** Sends current values to the engine. Params that act together share one function. */
export type ApplyParam<D extends ParamDescriptors> = (values: Readonly<ParamValues<D>>) => void;

/** The value to store, or undefined if it can't be used. */
function parseParamValue(descriptor: ParamDescriptor, value: unknown) {
  if (descriptor.kind === 'boolean') {
    // 0 and 1 come from data saved while toggles were numbers.
    if (value === 0 || value === 1) return value === 1;
    return typeof value === 'boolean' ? value : undefined;
  }
  if (descriptor.kind === 'choice') {
    return descriptor.options.find((option) => option === value);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(descriptor.min, Math.min(descriptor.max, value));
}

export function createParamState<D extends ParamDescriptors>(
  descriptors: D,
  appliers: Record<keyof D, ApplyParam<D>>,
  onChange: (changed: Partial<ParamValues<D>>) => void,
) {
  type Values = ParamValues<D>;
  let values = Object.fromEntries(
    Object.entries(descriptors).map(([key, { defaultValue }]) => [key, defaultValue]),
  ) as Values;

  const apply = (keys: (keyof D)[]) => {
    for (const applyParam of new Set(keys.map((key) => appliers[key]))) applyParam(values);
  };

  return {
    get values(): Readonly<Values> {
      return values;
    },

    /**
     * Stores every usable value, then applies them, so key order doesn't matter.
     * Unchanged values are applied again but not reported to `onChange`.
     */
    set(patch: Partial<Values>) {
      const usable: Partial<Values> = {};
      const changed: Partial<Values> = {};
      for (const key of Object.keys(patch) as (keyof D & string)[]) {
        if (!Object.hasOwn(descriptors, key)) continue;
        const value = parseParamValue(descriptors[key], patch[key]);
        if (value === undefined) continue;
        usable[key] = value;
        if (value !== values[key]) changed[key] = value;
      }
      values = { ...values, ...usable };
      apply(Object.keys(usable));
      if (Object.keys(changed).length) onChange(changed);
    },

    applyAll() {
      apply(Object.keys(descriptors));
    },
  };
}
