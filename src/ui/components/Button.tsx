/** Button variants and IconButton. */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { overridable } from '../frontend/overridable.tsx'

export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'danger'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  children: ReactNode
}

export const Button = overridable('Button', forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', className = '', type = 'button', ...rest },
  ref,
) {
  const variantClass = variant === 'secondary' ? '' : `btn-${variant}`
  return <button ref={ref} type={type} className={`btn ${variantClass} ${className}`.trim()} {...rest} />
}))

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  children: ReactNode
}

export const IconButton = overridable('IconButton', function IconButton({ label, className = '', type = 'button', children, ...rest }: IconButtonProps) {
  return (
    <button type={type} className={`icon-btn ${className}`.trim()} aria-label={label} {...rest}>
      {children}
    </button>
  )
})
