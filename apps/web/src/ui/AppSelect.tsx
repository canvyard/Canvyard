import { useRef, useState } from 'react'
import * as Select from '@radix-ui/react-select'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import { dropdownControlClassName, dropdownHeadingClassName, dropdownItemClassName, dropdownSelectedItemClassName, dropdownUnselectedItemClassName, dropdownSurfaceClassName, dropdownTriggerClassName } from './dropdownStyles'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
  group?: string
}

export function AppSelect({ value, options, onValueChange, disabled, className = '', id, 'aria-label': label }: {
  value: string
  options: SelectOption[]
  onValueChange: (value: string) => void
  disabled?: boolean
  className?: string
  id?: string
  'aria-label': string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [align, setAlign] = useState<'start' | 'end'>('start')
  const alignMenu = (open: boolean) => {
    if (!open || !trigger.current) return
    const bounds = trigger.current.getBoundingClientRect()
    setAlign(bounds.left + bounds.width / 2 > window.innerWidth / 2 ? 'end' : 'start')
  }

  // Radix reserves an empty item value. Prefix every value so callers can keep
  // using an empty string for a selectable placeholder or reset option.
  const encode = (value: string) => `value:${value}`
  const groups = [...new Set(options.map(option => option.group))]

  return <Select.Root onOpenChange={alignMenu} value={encode(value)} onValueChange={next => onValueChange(next.slice('value:'.length))} disabled={disabled}>
    <Select.Trigger ref={trigger} id={id} aria-label={label} className={`${dropdownControlClassName} ${dropdownTriggerClassName} ${className}`}>
      <span className="min-w-0 flex-1 truncate"><Select.Value /></span>
      <Select.Icon asChild><ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" /></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content position="popper" align={align} sideOffset={6} collisionPadding={8} className={`${dropdownSurfaceClassName} z-[700] max-h-[min(20rem,var(--radix-select-content-available-height))] w-max min-w-[min(max(14rem,var(--radix-select-trigger-width)),calc(100vw-16px))] max-w-[min(max(20rem,var(--radix-select-trigger-width)),calc(100vw-16px))] outline-none`}>
        <Select.ScrollUpButton className="flex items-center justify-center py-1 text-slate-400"><ChevronUp className="h-3.5 w-3.5" /></Select.ScrollUpButton>
        <Select.Viewport>
          {groups.map(group => <Select.Group key={group ?? ''}>
            <Select.Label className={dropdownHeadingClassName}>{group ?? label}</Select.Label>
            {options.filter(option => option.group === group).map(option => <Select.Item key={option.value} value={encode(option.value)} disabled={option.disabled} textValue={option.label} className={`${dropdownItemClassName} ${option.value === value ? dropdownSelectedItemClassName : dropdownUnselectedItemClassName}`}>
              <span className="min-w-0 [overflow-wrap:anywhere]"><Select.ItemText>{option.label}</Select.ItemText></span>
              <Select.ItemIndicator><Check className="h-3.5 w-3.5 shrink-0 text-indigo-600" /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.Group>)}
        </Select.Viewport>
        <Select.ScrollDownButton className="flex items-center justify-center py-1 text-slate-400"><ChevronDown className="h-3.5 w-3.5" /></Select.ScrollDownButton>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}
