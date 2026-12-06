// Types for the generated validator (see scripts/generate-validator.ts).
interface ValidateFunction {
  (data: unknown): boolean;
  errors?: { instancePath: string; message?: string; params: Record<string, unknown> }[] | null;
}
export declare const validate: ValidateFunction;
export default validate;
