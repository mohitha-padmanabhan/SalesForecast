import {useEffect, useId, useRef} from 'react';
import {ClearFilterButton} from './PlanningFilter';
import './PlanningMultiSelect.css';

export default function PlanningMultiSelect({label, value, options, onChange, allLabel}) {
  const id = useId();
  const ref = useRef(null);
  const selected = value.includes(allLabel) ? options : value.filter(x => options.includes(x));
  const all = selected.length === options.length;
  const update = values => onChange(values.length === options.length ? [allLabel] : values);
  useEffect(() => {
    const close = event => { if (!ref.current?.contains(event.target)) ref.current?.removeAttribute('open'); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  return <div className="filter-field planning-multi-select">
    <div className="filter-heading"><label id={id}>{label}</label><ClearFilterButton label={label} disabled={all} onClear={() => onChange([allLabel])}/></div>
    <details ref={ref} onKeyDown={event => {
      if (event.key === 'Escape' && ref.current?.open) {
        event.preventDefault(); event.stopPropagation(); ref.current.open = false;
        ref.current.querySelector('summary')?.focus();
      }
    }}>
      <summary aria-labelledby={id}>{all ? allLabel : selected.length ? selected.join(', ') : 'None selected'}<span aria-hidden="true">▾</span></summary>
      <div className="planning-multi-options" role="group" aria-labelledby={id}>
        <label><input type="checkbox" checked={all} onChange={() => onChange(all ? [] : [allLabel])}/>{allLabel}</label>
        {options.map(option => <label key={option}><input type="checkbox" checked={selected.includes(option)} onChange={() => update(selected.includes(option) ? selected.filter(x => x !== option) : [...selected, option])}/>{option}</label>)}
      </div>
    </details>
  </div>;
}
