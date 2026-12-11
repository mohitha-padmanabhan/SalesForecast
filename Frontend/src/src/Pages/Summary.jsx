import useStoredSelection from '../hooks/useStoredSelection';
import PlanningFilter, {ClearFilterButton} from '../components/PlanningFilter';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchFilterOptions, fetchGridData } from '../api/forecastApi';
import './Dashboard/Dashboard.css';
import './Summary.css';
import ExportMatrixButton from '../components/ExportMatrixButton';
import PlanningMultiSelect from '../components/PlanningMultiSelect';
import {selectSummaryMatrix, SUMMARY_COMBINATIONS} from '../utils/summaryMatrixSelection';
import ForecastComparisonChart from '../components/ForecastComparisonChart';
import { buildSummaryMatrix } from '../utils/summaryMatrix';

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const round = v => Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0;
const fmt = v => round(v).toLocaleString('en-US');
const pct = (a,b) => b ? `${Math.round((a/b)*100).toLocaleString('en-US')}%` : '—';
const sum = a => (a || []).reduce((s,v) => s + (Number(v)||0), 0);


export default function Summary(){
  const requestRef=useRef(0);
  const matrixTableRef=useRef(null);
  const [filters,setFilters]=useStoredSelection('filters', {state:'All',chainStatus:'All',premiseType:'All',topChain:'All',dateVersion:'',brandType:'All'});
  const [opts,setOpts]=useState({states:[],chainStatuses:[],premiseTypes:[],topChains:[],brands:[],versions:[]});
  const [items,setItems]=useState([]); const [stats,setStats]=useState({}); const [loading,setLoading]=useState(true); const [error,setError]=useState('');
  const [sortConfig,setSortConfig]=useState({key:'id',direction:'asc'}); const toggleSort=key=>setSortConfig(old=>({key,direction:old.key===key&&old.direction==='asc'?'desc':'asc'}));
   const [varianceMode,setVarianceMode]=useStoredSelection('varianceMode', 'budget'); const [yearFilter,setYearFilter]=useStoredSelection('summary.years.multi', ['All Years']); const [combo,setCombo]=useStoredSelection('summary.combinations.multi', ['All Combinations']); const [search,setSearch]=useStoredSelection('summary.search', '');

  useEffect(()=>{(async()=>{try{const d=await fetchFilterOptions(); const versions=d.date_versions||[]; setOpts({states:d.states||[],chainStatuses:d.chain_statuses||[],premiseTypes:d.premise_types||[],topChains:d.top_chains||[],brands:d.brands||[],versions}); setFilters(f=>({...f,dateVersion:versions.includes(f.dateVersion)?f.dateVersion:d.default_date_version||versions[0]||''}));}catch(e){setError(e.message)}finally{setLoading(false)}})()},[]);
  useEffect(()=>{if(!filters.dateVersion)return;(async()=>{try{const d=await fetchFilterOptions({state:filters.state,chainStatus:filters.chainStatus,premiseType:filters.premiseType,brandType:filters.brandType,dateVersion:filters.dateVersion});setOpts(o=>({...o,premiseTypes:d.premise_types||o.premiseTypes,topChains:d.top_chains||[],brands:d.brands||o.brands,states:d.states||o.states,chainStatuses:d.chain_statuses||o.chainStatuses,versions:d.date_versions||o.versions}))}catch{}})()},[filters.state,filters.chainStatus,filters.premiseType,filters.brandType,filters.dateVersion]);
  const load=useCallback(async()=>{
    if(!filters.dateVersion)return;
    const request=++requestRef.current;
    setLoading(true);setError('');
    try{const d=await fetchGridData(filters);if(request===requestRef.current){setItems(d.grid_data||[]);setStats(d.statistics||{})}}
    catch(e){if(request===requestRef.current)setError(e.response?.data?.detail||e.message)}
    finally{if(request===requestRef.current)setLoading(false)}
  },[filters]);
  useEffect(()=>{const timer=setTimeout(load,180);return()=>{clearTimeout(timer);requestRef.current+=1}},[load]);
  const selectedYear=Number((filters.dateVersion||'').slice(0,4))||new Date().getFullYear(); const prev1=selectedYear-2, prev2=selectedYear-1;
  const totals=useMemo(()=>{const actual=sum(items.flatMap(x=>x.actuals2026||[])), forecast=sum(items.flatMap(x=>x.forecasts2026||[])), budget=sum(items.flatMap(x=>x[`budget${selectedYear}`]||[]));return{actual,forecast,consensus:actual+forecast,budget,vbud:actual+forecast-budget}},[items,selectedYear]);
  const rows=useMemo(()=>items.filter(x=>x.planning_id.toLowerCase().includes(search.toLowerCase())).map(x=>{const a=sum(x.actuals2026),f=sum(x.forecasts2026),b=sum(x[`budget${selectedYear}`]);const prior=sum(x[`actuals${selectedYear-1}`]); const reference=varianceMode==='budget'?b:prior; return{id:x.planning_id,a,f,c:a+f,b,v:a+f-reference,p:reference?(a+f-reference)/reference*100:null}}).sort((x,y)=>{const {key,direction}=sortConfig;const factor=direction==='asc'?1:-1;if(key==='id')return factor*x.id.localeCompare(y.id,undefined,{numeric:true,sensitivity:'base'});const a=x[key],b=y[key];if(a==null&&b==null)return x.id.localeCompare(y.id);if(a==null)return 1;if(b==null)return -1;return factor*(a-b)||x.id.localeCompare(y.id,undefined,{numeric:true,sensitivity:'base'});}),[items,search,selectedYear,varianceMode,sortConfig]);
  const matrix = useMemo(() => buildSummaryMatrix(items, selectedYear, varianceMode), [items, selectedYear, varianceMode]);
  const visibleMatrix = useMemo(() => selectSummaryMatrix(items, selectedYear, varianceMode, yearFilter, combo), [items, selectedYear, varianceMode, yearFilter, combo]);
  const selectedVarianceBase=varianceMode==='budget'?totals.budget:sum(items.flatMap(x=>x[`actuals${selectedYear-1}`]||[])); const selectedVariance=totals.consensus-selectedVarianceBase; const varianceLabel=varianceMode==='budget'?'vBUD':'vPY';
  const [chartReset, setChartReset] = useState(0);
  const clear = () => {
    setFilters(f => ({state:'All', chainStatus:'All', premiseType:'All', topChain:'All', dateVersion:opts.versions[0] || f.dateVersion, brandType:'All'}));
    setYearFilter(['All Years']);
    setCombo(['All Combinations']);
    setSearch('');
    setVarianceMode('budget');
    setChartReset(value => value + 1);
  };
  useEffect(() => {
    const onEscape = event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        clear();
      }
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  });
  return <div className="dashboard-page summary-page">
    {loading && <div className="page-loading-overlay" role="status" aria-live="polite"><div className="page-loading-content"><div className="page-loading-spinner"/><strong>Loading Summary...</strong><span>Fetching your filtered forecast data.</span></div></div>}<section className="dashboard-header"><div><p className="eyebrow">COMMERCIAL PLANNING</p><h1>Forecast Summary</h1><p>Consolidated view across all Planning IDs matching the selected filters.</p></div></section>
    <section className="filters-card"><div className="filters-title-row"><h2>Filters</h2><div><span className="sync-text">Synced to Database</span><button className="clear-filters-btn" onClick={clear}>Clear Filters</button></div></div><div className="filters-grid">
      <PlanningFilter label="State" value={filters.state} options={opts.states} onChange={v=>setFilters(f=>({...f,state:v}))}/><PlanningFilter label="Chain Status" value={filters.chainStatus} options={opts.chainStatuses} onChange={v=>setFilters(f=>({...f,chainStatus:v}))}/><PlanningFilter label="Premise Type" value={filters.premiseType} options={opts.premiseTypes} onChange={v=>setFilters(f=>({...f,premiseType:v}))}/><PlanningFilter label="Top Chain" value={filters.topChain} options={opts.topChains} onChange={v=>setFilters(f=>({...f,topChain:v}))}/><PlanningFilter label="Date Version" required clearValue={opts.versions[0] || filters.dateVersion} value={filters.dateVersion} options={opts.versions} onChange={v=>setFilters(f=>({...f,dateVersion:v}))}/><PlanningFilter label="Brand Type (optional)" value={filters.brandType} options={opts.brands} onChange={v=>setFilters(f=>({...f,brandType:v}))}/>
    </div></section>
    {error&&<div className="summary-error">{error}</div>}{loading&&<div className="summary-loading">Loading summary from database…</div>}
    <section className="summary-metrics-panel" aria-labelledby="summary-metrics-title">
      <div className="summary-metrics-header">
        <div>
          <h2 id="summary-metrics-title">Summary metrics</h2>
          <p>Choose the reference for variance values in the summary and tables.</p>
        </div>
        <div className="variance-toggle summary-variance-toggle" role="group" aria-label="Summary variance comparison">
          <span>Variance comparison</span>
          <button type="button" className={varianceMode==='budget'?'selected':''} aria-pressed={varianceMode==='budget'} onClick={()=>setVarianceMode('budget')}>Variance to budget</button>
          <button type="button" className={varianceMode==='prior'?'selected':''} aria-pressed={varianceMode==='prior'} onClick={()=>setVarianceMode('prior')}>Variance to prior year</button>
        </div>
      </div>
    <section className="summary-kpis"><div><span>Actuals {selectedYear}</span><strong>{fmt(totals.actual)} <small>9L</small></strong></div><div><span>Forecast {selectedYear}</span><strong>{fmt(totals.forecast)} <small>9L</small></strong></div><div className="primary"><span>{selectedYear} Total</span><strong>{fmt(totals.consensus)} <small>9L</small></strong></div><div><span>Annual Target</span><strong>{fmt(totals.budget)} <small>9L</small></strong><div className="summary-variance-result" aria-live="polite" aria-atomic="true">
          <span>{varianceMode==='budget' ? `Consensus vs Budget ${selectedYear}` : `Consensus vs Actuals ${selectedYear-1}`}</span>
          <em>{varianceLabel} {fmt(selectedVariance)} · {pct(selectedVariance,selectedVarianceBase)}</em>
        </div></div></section>
    </section>

    <ForecastComparisonChart resetKey={chartReset} matrix={matrix} selectedYear={selectedYear} months={MONTHS} hasData={items.length > 0} />
    <section className="summary-card"><div className="matrix-head"><div><p className="eyebrow">FORECAST MATRIX</p><h2>Aggregated Monthly Forecast</h2></div><div className="matrix-controls"><ExportMatrixButton tableRef={matrixTableRef} disabled={loading || !items.length || !visibleMatrix.length} title="Aggregated Monthly Forecast" filename="Aggregated_Monthly_Forecast" metadata={{'State':filters.state,'Chain Status':filters.chainStatus,'Premise Type':filters.premiseType,'Top Chain':filters.topChain,'Brand':filters.brandType,'Date Version':filters.dateVersion,'Year Filter':yearFilter.join(', '),'View Combination':combo.join(', '),'Variance Comparison':varianceMode==='budget'?'Current Year (vBUD)':'Prior Year (vPY)','Planning IDs':items.length,'Units':'9L cases; variance percentage rows are percentages'}}/><PlanningMultiSelect label="Year Filter" value={yearFilter} options={[String(prev1), String(prev2), String(selectedYear), String(selectedYear + 1)]} allLabel="All Years" onChange={setYearFilter}/><PlanningMultiSelect label="View Combination Filter" value={combo} options={SUMMARY_COMBINATIONS} allLabel="All Combinations" onChange={setCombo}/></div></div><div className="summary-table-wrap"><table className="matrix-table" ref={matrixTableRef}><thead><tr><th>YEAR / TYPE</th>{MONTHS.map(m=><th key={m}>{m}</th>)}<th>TOTAL</th></tr></thead><tbody>{visibleMatrix.map(r=><tr key={r.label} className={`matrix-${r.type}`}><th>{r.label}</th>{r.vals.map((v,i)=><td key={i}>{r.type==='percent'?(v==null?'—':`${Math.round(v)}%`):fmt(v)}{r.type==='consensus'&&<small>{i<(r.actualCount||0)?'Actuals':'Forecast'}</small>}</td>)}<td><b>{r.type==='percent' ? (r.total==null?'—':`${Math.round(r.total).toLocaleString('en-US')}%`) : r.type==='variance' ? fmt(r.total) : fmt(sum(r.vals))}</b></td></tr>)}</tbody></table></div></section>
    <section className="summary-card"><div className="summary-card-head"><div><p className="eyebrow">PLANNING ID SUMMARY</p><h2>{filters.state==='All'?'All States':filters.state} · {items.length} Planning IDs</h2></div><div className="summary-search-field"><div className="filter-heading"><label htmlFor="planning-id-search">Planning ID Search</label><ClearFilterButton label="Planning ID Search" disabled={!search} onClear={()=>setSearch('')}/></div><input id="planning-id-search" className="summary-search" placeholder="Search Planning ID" value={search} onChange={e=>setSearch(e.target.value)}/></div></div><div className="summary-table-wrap"><table className="summary-table"><thead><tr>{[['id','Planning ID'],['a',`Actuals ${selectedYear}`],['f',`Forecast ${selectedYear}`],['c',`Consensus ${selectedYear}`],['b',`Budget ${selectedYear}`],['v',varianceLabel],['p',`${varianceLabel} %`]].map(([key,label])=><th key={key} aria-sort={sortConfig.key===key?(sortConfig.direction==='asc'?'ascending':'descending'):'none'}><button type="button" className="summary-sort-btn" onClick={()=>toggleSort(key)} title={`Sort ${label} ${sortConfig.key===key&&sortConfig.direction==='asc'?'descending':'ascending'}`}>{label}<span className="summary-sort-arrows" aria-hidden="true"><span className={sortConfig.key===key&&sortConfig.direction==='asc'?'active':''}>▲</span><span className={sortConfig.key===key&&sortConfig.direction==='desc'?'active':''}>▼</span></span></button></th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.id}><td>{r.id}</td><td>{fmt(r.a)}</td><td>{fmt(r.f)}</td><td>{fmt(r.c)}</td><td>{fmt(r.b)}</td><td className={r.v<0?'negative':'positive'}>{fmt(r.v)}</td><td className={(r.p||0)<0?'negative':'positive'}>{r.p==null?'—':`${Math.round(r.p)}%`}</td></tr>)}</tbody><tfoot><tr><th>TOTAL</th><th>{fmt(totals.actual)}</th><th>{fmt(totals.forecast)}</th><th>{fmt(totals.consensus)}</th><th>{fmt(totals.budget)}</th><th>{fmt(selectedVariance)}</th><th>{pct(selectedVariance,selectedVarianceBase)}</th></tr></tfoot></table></div></section>
    <div className="summary-foot">Loaded {stats.latest_load_timestamp||'—'} · Date Version {filters.dateVersion||'—'}</div>
  </div>
}




  