import { Field as BaseField } from "@base-ui/react/field";
import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";

export interface FieldProps extends Omit<BaseField.Root.Props, "className"> {
  className?: string | undefined;
}

export function Field({ className, ...props }: FieldProps) {
  return <BaseField.Root className={cn("field flex flex-col gap-1 mb-4", className)} {...props} />;
}

export interface FieldLabelProps extends Omit<BaseField.Label.Props, "className"> {
  className?: string | undefined;
}

export function FieldLabel({ className, ...props }: FieldLabelProps) {
  return <BaseField.Label className={cn("field-label text-meta font-medium text-text-dim", className)} {...props} />;
}

export interface FieldHintProps extends Omit<BaseField.Description.Props, "className"> {
  className?: string | undefined;
}

export function FieldHint({ className, ...props }: FieldHintProps) {
  return <BaseField.Description className={cn("field-hint text-meta text-text-dim", className)} {...props} />;
}

export interface FieldErrorProps extends Omit<BaseField.Error.Props, "className"> {
  className?: string | undefined;
}

export function FieldError({ className, ...props }: FieldErrorProps) {
  return <BaseField.Error className={cn("text-meta text-status-blocked", className)} {...props} />;
}

const CONTROL_BASE =
  "min-h-[var(--pointer-target)] h-[var(--control-h)] px-3 rounded-md border border-border-input bg-input bg-clip-padding shadow-inset text-text-strong font-[inherit] text-[length:var(--field-fs)] transition-[border-color,box-shadow,background-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover-fine:hover:enabled:border-[color-mix(in_srgb,var(--text)_35%,var(--border-input))] disabled:opacity-55 disabled:cursor-default disabled:bg-elevated data-[disabled]:opacity-55 data-[disabled]:cursor-default data-[disabled]:bg-elevated data-[invalid]:border-status-blocked aria-invalid:border-status-blocked data-[armed]:text-[length:max(var(--fs-input),var(--field-fs))] focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]";

export type InputProps = ComponentPropsWithRef<"input">;

export function Input({
  className,
  id,
  name,
  value,
  defaultValue,
  disabled,
  autoFocus,
  "aria-describedby": ariaDescribedBy,
  ref,
  ...props
}: InputProps) {
  return (
    <BaseField.Control
      id={id}
      name={name}
      value={value}
      defaultValue={defaultValue}
      disabled={disabled}
      autoFocus={autoFocus}
      aria-describedby={ariaDescribedBy}
      className={cn("input", CONTROL_BASE, className)}
      render={<input ref={ref} {...props} />}
    />
  );
}

export type SelectProps = ComponentPropsWithRef<"select">;

export function Select({
  className,
  id,
  name,
  value,
  defaultValue,
  disabled,
  autoFocus,
  "aria-describedby": ariaDescribedBy,
  ref,
  ...props
}: SelectProps) {
  return (
    <BaseField.Control
      id={id}
      name={name}
      value={value}
      defaultValue={defaultValue}
      disabled={disabled}
      autoFocus={autoFocus}
      aria-describedby={ariaDescribedBy}
      className={cn("select", CONTROL_BASE, className)}
      render={<select ref={ref} {...props} />}
    />
  );
}

export type TextareaProps = ComponentPropsWithRef<"textarea">;

export function UiTextarea({
  className,
  id,
  name,
  value,
  defaultValue,
  disabled,
  autoFocus,
  "aria-describedby": ariaDescribedBy,
  ref,
  ...props
}: TextareaProps) {
  return (
    <BaseField.Control
      id={id}
      name={name}
      value={value}
      defaultValue={defaultValue}
      disabled={disabled}
      autoFocus={autoFocus}
      aria-describedby={ariaDescribedBy}
      className={cn(
        "input",
        CONTROL_BASE,
        "h-auto min-h-[calc(var(--control-h)*2)] py-[var(--space-2)] leading-[var(--lh-base)] resize-y pointer-coarse:h-auto",
        className,
      )}
      render={<textarea ref={ref} {...props} />}
    />
  );
}
