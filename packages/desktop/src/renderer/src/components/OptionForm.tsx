import { useId, useMemo, useState } from 'react'
import FolderOpen from 'lucide-react/icons/folder-open'
import { getFileExtensionError } from '@shared/file-options'
import type {
  InputFieldDefinition,
  OptionCase,
  OptionDefinition,
  OptionValue,
  OptionValueMap
} from '@shared/interface'
import { formatFrontendError, frontendLogger } from '@renderer/utils/logger'

interface OptionFormProps {
  optionKeys: string[]
  definitions: Record<string, OptionDefinition>
  values: OptionValueMap
  disabled?: boolean
  depth?: number
  visited?: Set<string>
  onChange: (optionKey: string, value: OptionValue) => void
}

function getDefaultValue(def: OptionDefinition): OptionValue {
  const type = def.type ?? 'select'
  if (type === 'file') return def.default ?? ''
  if (type === 'input') {
    const out: Record<string, string> = {}
    for (const field of def.inputs ?? []) {
      out[field.name] = field.default ?? ''
    }
    return out
  }
  if (type === 'checkbox') {
    return Array.isArray(def.default_case) ? [...def.default_case] : []
  }
  if (typeof def.default_case === 'string') {
    return def.default_case
  }
  return def.cases?.[0]?.name ?? ''
}

function isSwitchYes(name: string): boolean {
  const lowered = name.toLowerCase()
  return lowered === 'yes' || lowered === 'y'
}

function isSwitchNo(name: string): boolean {
  const lowered = name.toLowerCase()
  return lowered === 'no' || lowered === 'n'
}

function isSwitchChecked(currentName: string, yesCase?: OptionCase): boolean {
  if (!yesCase) return false
  if (currentName === yesCase.name) return true
  if (isSwitchYes(currentName) && isSwitchYes(yesCase.name)) return true
  if (isSwitchNo(currentName) && isSwitchYes(yesCase.name)) return false
  return false
}

function InputFieldRow({
  field,
  value,
  disabled,
  onChange
}: {
  field: InputFieldDefinition
  value: string
  disabled?: boolean
  onChange: (next: string) => void
}): React.JSX.Element {
  const inputId = useId()
  const [pickError, setPickError] = useState<string | null>(null)
  const widgetType = field.input_type ?? 'text'
  const fieldLabel = field.label ?? field.name

  const validationError = useMemo(() => {
    const extensionError =
      widgetType === 'file' ? getFileExtensionError(value, field.extensions) : null
    if (extensionError) {
      return extensionError
    }
    if (!field.verify) {
      return null
    }
    try {
      const ok = new RegExp(field.verify).test(value)
      return ok ? null : (field.pattern_msg ?? `格式不符合要求: ${field.verify}`)
    } catch {
      return null
    }
  }, [value, widgetType, field.extensions, field.verify, field.pattern_msg])

  const error = pickError ?? validationError

  const handleChange = (next: string): void => {
    setPickError(null)
    onChange(next)
  }

  const handlePick = async (): Promise<void> => {
    if (widgetType !== 'file' && widgetType !== 'directory') return
    setPickError(null)
    try {
      const picked = await window.api.fs.select(widgetType, field.extensions)
      if (picked !== null) {
        frontendLogger.debug('system', `字段 "${fieldLabel}" 已选择路径: ${picked}`)
        handleChange(picked)
      } else {
        frontendLogger.debug('system', `字段 "${fieldLabel}" 取消路径选择`)
      }
    } catch (err) {
      const msg = formatFrontendError(err)
      setPickError(`选择路径失败: ${msg}`)
      frontendLogger.error('system', `字段 "${fieldLabel}" 打开路径选择弹窗失败: ${msg}`, {
        ui: true
      })
    }
  }

  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1">
      <label
        className="min-w-0 truncate text-xs leading-[1.35] font-medium text-ink-secondary"
        htmlFor={inputId}
        title={fieldLabel}
      >
        {fieldLabel}
      </label>
      <div className="flex min-w-0 items-center gap-1.5">
        <input
          id={inputId}
          className="min-w-0 flex-1"
          type={field.password ? 'password' : 'text'}
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          placeholder={field.description ?? ''}
          disabled={disabled}
        />
        {(widgetType === 'file' || widgetType === 'directory') && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handlePick()}
            disabled={disabled}
          >
            <FolderOpen size={12} />
            {widgetType === 'directory' ? '选目录' : '选文件'}
          </button>
        )}
      </div>
      {error && <small className="col-start-2 text-[11.5px] text-err">{error}</small>}
    </div>
  )
}

export function OptionForm({
  optionKeys,
  definitions,
  values,
  disabled = false,
  depth = 0,
  visited = new Set<string>(),
  onChange
}: OptionFormProps): React.JSX.Element | null {
  if (optionKeys.length === 0) return null

  return (
    <div
      className={`flex max-w-[560px] flex-col gap-2.5 ${
        depth > 0 ? 'mt-1.5 ml-1.5 border-l border-line-strong pl-3' : ''
      }`}
    >
      {optionKeys.map((key) => {
        if (visited.has(key)) return null
        const def = definitions[key]
        if (!def) return null

        const nextVisited = new Set(visited)
        nextVisited.add(key)

        const type = def.type ?? 'select'
        const rawValue = values[key] !== undefined ? values[key] : getDefaultValue(def)
        const label = def.label ?? key

        if (type === 'file') {
          return (
            <div key={key} className="flex flex-col gap-[5px]">
              <InputFieldRow
                field={{
                  name: key,
                  label,
                  description: def.description,
                  input_type: 'file',
                  extensions: def.extensions
                }}
                value={typeof rawValue === 'string' ? rawValue : (def.default ?? '')}
                disabled={disabled}
                onChange={(path) => onChange(key, path)}
              />
            </div>
          )
        }

        if (type === 'input') {
          const record: Record<string, string> =
            rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) ? rawValue : {}
          return (
            <div key={key} className="flex flex-col gap-[5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">{label}</span>
              </div>
              {def.description && (
                <small className="text-[11.5px] leading-[1.4] text-ink-muted">
                  {def.description}
                </small>
              )}
              <div className="flex flex-col gap-2">
                {(def.inputs ?? []).map((field) => (
                  <InputFieldRow
                    key={field.name}
                    field={field}
                    value={record[field.name] ?? field.default ?? ''}
                    disabled={disabled}
                    onChange={(nextVal) =>
                      onChange(key, {
                        ...record,
                        [field.name]: nextVal
                      })
                    }
                  />
                ))}
              </div>
            </div>
          )
        }

        if (type === 'switch') {
          const cases = def.cases ?? []
          const yesCase = cases.find((c) => isSwitchYes(c.name)) ?? cases[0]
          const noCase = cases.find((c) => c !== yesCase) ?? cases[1]
          const currentName = typeof rawValue === 'string' ? rawValue : (yesCase?.name ?? '')
          const checked = isSwitchChecked(currentName, yesCase)
          const activeCase: OptionCase | undefined = checked ? yesCase : noCase

          return (
            <div key={key} className="flex flex-col gap-[5px]">
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs font-semibold text-ink">{label}</span>
                  {def.description && (
                    <small className="text-[11.5px] leading-[1.4] text-ink-muted">
                      {def.description}
                    </small>
                  )}
                </div>
                <span className="inline-flex flex-none items-center gap-2">
                  <span className="text-[11.5px] text-ink-secondary">
                    {activeCase?.label ?? activeCase?.name ?? ''}
                  </span>
                  <span className={`toggle-switch${checked ? ' is-checked' : ''}`}>
                    <input
                      type="checkbox"
                      className="absolute inset-0 m-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
                      checked={checked}
                      disabled={disabled}
                      onChange={(e) => {
                        const target = e.target.checked ? yesCase : noCase
                        if (target) onChange(key, target.name)
                      }}
                    />
                    <span className="toggle-thumb" />
                  </span>
                </span>
              </label>
              {activeCase?.option && activeCase.option.length > 0 && (
                <OptionForm
                  optionKeys={activeCase.option}
                  definitions={definitions}
                  values={values}
                  disabled={disabled}
                  depth={depth + 1}
                  visited={nextVisited}
                  onChange={onChange}
                />
              )}
            </div>
          )
        }

        if (type === 'checkbox') {
          const cases = def.cases ?? []
          const selected = new Set(Array.isArray(rawValue) ? rawValue : [])
          const minCount = def.min_count ?? 0
          const maxCount = def.max_count
          const belowMin = selected.size < minCount

          return (
            <div key={key} className="flex flex-col gap-[5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">{label}</span>
                <span className="text-[11px] text-ink-muted tabular-nums">
                  已选 {selected.size}
                  {maxCount !== undefined ? `/${maxCount}` : ''}
                  {minCount > 0 ? ` · 至少 ${minCount}` : ''}
                </span>
              </div>
              {def.description && (
                <small className="text-[11.5px] leading-[1.4] text-ink-muted">
                  {def.description}
                </small>
              )}
              <div className="flex flex-col gap-1.5">
                {cases.map((c) => {
                  const isChecked = selected.has(c.name)
                  const atMax = maxCount !== undefined && !isChecked && selected.size >= maxCount
                  return (
                    <div key={c.name}>
                      <label
                        className={`inline-flex items-center gap-[7px] text-[12.5px] text-ink ${
                          atMax ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="size-3.5 accent-cobalt"
                          checked={isChecked}
                          disabled={disabled || atMax}
                          onChange={(e) => {
                            const nextSet = new Set(selected)
                            if (e.target.checked) {
                              if (maxCount !== undefined && nextSet.size >= maxCount) return
                              nextSet.add(c.name)
                            } else {
                              nextSet.delete(c.name)
                            }
                            const ordered = cases
                              .map((item) => item.name)
                              .filter((name) => nextSet.has(name))
                            onChange(key, ordered)
                          }}
                        />
                        <span>{c.label ?? c.name}</span>
                      </label>
                      {isChecked && c.option && c.option.length > 0 && (
                        <OptionForm
                          optionKeys={c.option}
                          definitions={definitions}
                          values={values}
                          disabled={disabled}
                          depth={depth + 1}
                          visited={nextVisited}
                          onChange={onChange}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
              {belowMin && (
                <small className="text-[11.5px] text-err">请至少选择 {minCount} 项</small>
              )}
            </div>
          )
        }

        // select
        const cases = def.cases ?? []
        const selectedName = typeof rawValue === 'string' ? rawValue : (cases[0]?.name ?? '')
        const activeCase = cases.find((c) => c.name === selectedName) ?? cases[0]
        const selectDescription = activeCase?.description ?? def.description

        return (
          <div key={key} className="flex flex-col gap-[5px]">
            <label className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1">
              <span
                className="min-w-0 truncate text-xs leading-[1.35] font-medium text-ink-secondary"
                title={label}
              >
                {label}
              </span>
              <select
                className="w-full min-w-0"
                value={activeCase?.name ?? ''}
                disabled={disabled}
                onChange={(e) => onChange(key, e.target.value)}
              >
                {cases.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.label ?? c.name}
                  </option>
                ))}
              </select>
              {selectDescription && (
                <small className="col-start-2 text-[11.5px] leading-[1.4] text-ink-muted">
                  {selectDescription}
                </small>
              )}
            </label>
            {activeCase?.option && activeCase.option.length > 0 && (
              <OptionForm
                optionKeys={activeCase.option}
                definitions={definitions}
                values={values}
                disabled={disabled}
                depth={depth + 1}
                visited={nextVisited}
                onChange={onChange}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
