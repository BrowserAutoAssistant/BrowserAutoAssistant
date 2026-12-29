import { memo, useState } from 'react'
import ChevronDown from 'lucide-react/icons/chevron-down'
import ChevronRight from 'lucide-react/icons/chevron-right'
import type { OptionValue, OptionValueMap, ResolvedProjectInterface } from '@shared/interface'
import { OptionForm } from './OptionForm'

interface GlobalOptionsSectionProps {
  projectInterface: ResolvedProjectInterface
  values: OptionValueMap
  disabled?: boolean
  onChange: (optionKey: string, value: OptionValue) => void
}

export const GlobalOptionsSection = memo(function GlobalOptionsSection({
  projectInterface,
  values,
  disabled = false,
  onChange
}: GlobalOptionsSectionProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false)

  if (projectInterface.global_option.length === 0) {
    return null
  }

  return (
    <div className="flex-none border-b border-line bg-inset">
      <button
        type="button"
        className="flex h-[34px] w-full cursor-pointer items-center gap-1.5 px-4 text-left text-xs font-medium text-ink-secondary transition-colors duration-120 ease-in-out hover:bg-hover hover:text-ink"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span className="flex-1">全局选项</span>
        <span className="text-[11.5px] text-ink-muted tabular-nums">
          {projectInterface.global_option.length} 项
        </span>
      </button>
      {open && (
        <div className="border-t border-line bg-surface pt-2.5 pr-4 pb-3 pl-[35px]">
          <OptionForm
            optionKeys={projectInterface.global_option}
            definitions={projectInterface.option}
            values={values}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
      )}
    </div>
  )
})
