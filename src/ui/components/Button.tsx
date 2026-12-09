/** Button variants and IconButton. */
import type { ButtonHTMLAttributes, ReactNode } from 'react'

export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'danger'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  children: ReactNode
}

export function Button({ variant = 'secondary', className = '', type = 'button', ...rest }: ButtonProps) {
  const variantClass = variant === 'secondary' ? '' : `btn-${variant}`
  return <button type={type} className={`btn ${variantClass} ${className}`.trim()} {...rest} />
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  children: ReactNode
}

export function IconButton({ label, className = '', type = 'button', children, ...rest }: IconButtonProps) {
  return (
    <button type={type} className={`icon-btn ${className}`.trim()} aria-label={label} {...rest}>
      {children}
    </button>
  )
}
