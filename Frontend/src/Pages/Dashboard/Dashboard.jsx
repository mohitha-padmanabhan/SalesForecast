import useStoredSelection from '../../hooks/useStoredSelection';
import PlanningFilter, {ClearFilterButton} from '../../components/PlanningFilter';
import React, { useEffect, useMemo, useState, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  fetchFilterOptions, 
  fetchGridData, 
  submitForecastAdjustments, 
  fetchItemMasterData,
  fetchExistingDemandPlanIds,
  checkPlanningItemCreation,
  createNewPlanningItem
} from '../../api/forecastApi';
import './Dashboard.css';
import ExportMatrixButton from '../../components/ExportMatrixButton';
import ForecastNumberInput from '../../components/ForecastNumberInput';
import useStateEditLock from '../../hooks/useStateEditLock';
import {allocateYearTotal, applyMatrixWorkbook, readImportWorkbook} from '../../utils/importMatrix';

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

const roundDisplayValue = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  const rounded = Math.round(numeric);
  return Object.is(rounded, -0) ? 0 : rounded;
};

const formatDisplayNumber = (value) => {
  return roundDisplayValue(value).toLocaleString('en-US');
};

const formatDisplayPercent = (value) => {
  return `${roundDisplayValue(value).toLocaleString('en-US')}%`;
};

const COMBINATION_OPTIONS = [
  { value: 'actual_forecast', label: 'Actuals + Forecasts' },
  { value: 'actual_only', label: 'Actuals Only' },
  { value: 'forecast_only', label: 'Forecasts Only' },
  { value: 'pre_forecast_only', label: 'Statistical Forecasts Only' },
  { value: 'budget_only', label: 'Budget Only' },
  { value: 'variance_budget', label: 'Variance to Budget (vBUD / vBUD %)' },
  { value: 'variance_prior_year', label: 'Variance to Prior Year (vPY / vPY %)' }
];

function makeDynamicRows(plan) {
  if (!plan) return [];

  const extractedYears = new Set();
  Object.keys(plan).forEach(key => {
    const match = key.match(/(?:actuals|forecasts|prevForecasts|budget)(\d{4})/);
    if (match) {
      extractedYears.add(parseInt(match[1], 10));
    }
  });

  const currentYear = new Date().getFullYear();
  const yearsList = extractedYears.size > 0 
    ? Array.from(extractedYears).sort((a, b) => a - b)
    : [currentYear - 2, currentYear - 1, currentYear, currentYear + 1];

  const rows = [];

  yearsList.forEach((year) => {
    const actualsArr = plan[`actuals${year}`] || [];
    const forecastsArr = plan[`forecasts${year}`] || [];
    const prevForecastsArr = plan[`prevForecasts${year}`] || [];
    const budgetArr = plan[`budget${year}`] || [];
    const idsArr = plan[`ids${year}`] || [];

    MONTHS.forEach((month, idx) => {
      let kind = 'Actual';
      let value = 0;
      let budgetVal = budgetArr[idx] !== undefined && budgetArr[idx] !== null ? Number(budgetArr[idx]) : null;
      
      let previouslyForecasted = prevForecastsArr[idx] !== undefined && prevForecastsArr[idx] !== null 
        ? Number(prevForecastsArr[idx]) 
        : null;

      if (year < currentYear) {
        kind = 'Actual';
        value = actualsArr[idx] ?? 0;
      } else if (year > currentYear) {
        kind = 'Forecast';
        value = forecastsArr[idx] ?? 0;
      } else {
        // Current Year Logic: completed months are Actuals; current/future months are Forecasts
        const currentMonthIndex = new Date().getMonth(); // Jan=0, Sep=8
        if (idx < currentMonthIndex) {
          kind = 'Actual';
          value = actualsArr[idx] ?? 0;
        } else {
          kind = 'Forecast';
          value = forecastsArr[idx - currentMonthIndex] ?? 0;
        }
      }

      rows.push({
        id: idsArr[idx] || 0,
        key: `${year}-${idx + 1}`,
        year: year,
        month: month,
        monthIndex: idx,
        kind: kind,
        value: Number(value) || 0,
        previouslyForecasted: previouslyForecasted,
        budgetVal: budgetVal
      });
    });
  });

  return rows;
}

function Dashboard() {
  const navigate = useNavigate();
  const [tempTotalInputs, setTempTotalInputs] = useState({});
  const [filters, setFilters] = useStoredSelection('filters', { 
    state: 'All', 
    chainStatus: 'All', 
    premiseType: 'All', 
    topChain: 'All', 
    dateVersion: '', 
    brandType: 'All' 
  });
  
  const [filterOptions, setFilterOptions] = useState({
    states: [],
    chainStatuses: [],
    premiseTypes: [],
    topChains: [],
    brands: [],
    versions: []
  });

  const [gridData, setGridData] = useState([]);
  const [selectedId, setSelectedId] = useStoredSelection('dashboard.planningId', '');
  const selectedIdRef = useRef(selectedId);
  const [selectionWarning, setSelectionWarning] = useState('');
  const [planType, setPlanType] = useState(null);
  const [annualTarget, setAnnualTarget] = useState(0);
  const [rows, setRows] = useState([]);
  const [saved, setSaved] = useState(false);
  const [latestLoadTimestamp, setLatestLoadTimestamp] = useState('');
  const [latestDateVersion, setLatestDateVersion] = useState('');
  
  const [initialLoading, setInitialLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  
  const [tableFilters, setTableFilters] = useStoredSelection('dashboard.matrix', { 
    years: [], 
    dataCombinations: COMBINATION_OPTIONS.map(c => c.value) 
  });

  const [isYearDropdownOpen, setIsYearDropdownOpen] = useState(false);
  const [isComboDropdownOpen, setIsComboDropdownOpen] = useState(false);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [submittingModal, setSubmittingModal] = useState(false);
  const [forecastSubmitting, setForecastSubmitting] = useState(false);
  const stateEdit = useStateEditLock(filters.state, forecastSubmitting || submittingModal);
  const [varianceMode, setVarianceMode] = useStoredSelection('varianceMode', 'budget');
  const [newItemForm, setNewItemForm] = useState({
    demandPlanId: '',
    templateChoice: 'existing',
    existingDemandPlanId: ''
  });

  const [demandPlanOptions, setDemandPlanOptions] = useState([]);
  const [existingForecastPlanIds, setExistingForecastPlanIds] = useState([]);
  const [loadingModalIds, setLoadingModalIds] = useState(false);
  const [modalIdsKey, setModalIdsKey] = useState('');
  const [modalIdsError, setModalIdsError] = useState('');
  const [loadingDemandIds, setLoadingDemandIds] = useState(false);
  const [demandIdsError, setDemandIdsError] = useState('');
  const [demandIdsKey, setDemandIdsKey] = useState('');
  const demandIdsReady = demandIdsKey === JSON.stringify(filters) && !loadingDemandIds && !demandIdsError;
  const [matrixExpanded, setMatrixExpanded] = useState(false);
  const matrixDialogRef = useRef(null);
  const matrixTableRef = useRef(null);
  const importInputRef = useRef(null);
  const importContextRef = useRef(null);
  const [importing, setImporting] = useState(false);
  const [loadedFilters, setLoadedFilters] = useState(null);
  const expandButtonRef = useRef(null);
  const forecastRequestRef = useRef(0);
  const modalContextKey = JSON.stringify([filters, newItemForm.demandPlanId, newItemForm.templateChoice, newItemForm.existingDemandPlanId]);
  const duplicateCheckPending = loadingModalIds || modalIdsKey !== modalContextKey;

  useEffect(() => {
    if (!matrixExpanded) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const dialog = matrixDialogRef.current;
    dialog?.querySelector('button')?.focus();
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMatrixExpanded(false);
        return;
      }
      if (event.key === 'Tab') {
        const controls = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')].filter(el => el.getClientRects().length);
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey, true);
      expandButtonRef.current?.focus();
    };
  }, [matrixExpanded]);

  const yearDropdownRef = useRef(null);
  const comboDropdownRef = useRef(null);

  const [isIdAlreadyExisting, setIsIdAlreadyExisting] = useState(false);

  const isAnyFilterSelected = useMemo(() => {
    return (
      filters.state !== 'All' ||
      filters.chainStatus !== 'All' ||
      filters.premiseType !== 'All' ||
      filters.topChain !== 'All' ||
      filters.brandType !== 'All'
    );
  }, [filters]);

  // Initial Load: Fetch master filter options once
  useEffect(() => {
    if (localStorage.getItem('isLoggedIn') !== 'true') {
      navigate('/login');
      return;
    }

    const fetchInitialData = async () => {
      setInitialLoading(true);
      try {
        const data = await fetchFilterOptions();
        
        setFilterOptions({
          states: data.states || [],
          chainStatuses: data.chain_statuses || ["CHAIN", "INDEPENDENT"],
          premiseTypes: data.premise_types || [],
          topChains: data.top_chains || [],
          brands: data.brands || [],
          versions: (data.date_versions || []).slice(0, 3)
        });

        const defaultVersion = data.default_date_version || (data.date_versions && data.date_versions[0]) || '';
        setLatestDateVersion(defaultVersion);
        
        setFilters(prev => ({ 
          ...prev, 
          dateVersion: (data.date_versions || []).includes(prev.dateVersion) ? prev.dateVersion : defaultVersion 
        }));


      } catch (err) {
        console.error('Failed to load initial dataset:', err);
      } finally {
        setInitialLoading(false);
      }
    };

    fetchInitialData();
  }, [navigate]);

  // Cascading Filter Logic: Updates downstream choices safely
  useEffect(() => {
    if (initialLoading) return;

    let active = true;
    const updateCascadingFilters = async () => {
      try {
        const data = await fetchFilterOptions({
          state: filters.state,
          chainStatus: filters.chainStatus,
          premiseType: filters.premiseType,
          brandType: filters.brandType,
          dateVersion: filters.dateVersion
        });

        if (!active) return;
        setFilterOptions(prev => {
          const updatedTopChains = data.top_chains || [];
          const updatedPremiseTypes = data.premise_types || [];

          return {
            ...prev,
            states: data.states && data.states.length > 0 ? data.states : prev.states,
            chainStatuses: data.chain_statuses && data.chain_statuses.length > 0 ? data.chain_statuses : prev.chainStatuses,
            premiseTypes: updatedPremiseTypes.length > 0 ? updatedPremiseTypes : prev.premiseTypes,
            topChains: updatedTopChains
          };
        });

        if (filters.chainStatus === 'INDEPENDENT') {
          if (filters.topChain !== 'Other') {
            setFilters(prev => ({ ...prev, topChain: 'Other' }));
          }
        } else if (filters.topChain !== 'All' && !(data.top_chains || []).includes(filters.topChain)) {
          setFilters(prev => ({ ...prev, topChain: 'All' }));
        }
      } catch (err) {
        console.error('Failed to update cascading filters:', err);
      }
    };

    updateCascadingFilters();
    return () => { active = false; };
  }, [filters.state, filters.chainStatus, filters.premiseType, filters.brandType, filters.dateVersion, filters.topChain, initialLoading]);

  // Item Master IDs follow the Brand filter selected on the dashboard.
  // With All Brands selected, the complete item-master list is shown.
  useEffect(() => {
    if (initialLoading || !isModalOpen || !filters.dateVersion) return;
    let active = true;
    const key = JSON.stringify(filters);
    setLoadingDemandIds(true);
    setDemandIdsError('');
    setDemandIdsKey('');
    setDemandPlanOptions([]);
    const loadItemMasterIds = async () => {
      try {
        const [masterRecords, existingIds] = await Promise.all([
          fetchItemMasterData(filters.brandType || 'All'),
          fetchExistingDemandPlanIds(filters),
        ]);
        if (!active) return;
        const normalize = value => String(value).trim().toLowerCase();
        const existing = new Set(existingIds.map(normalize));
        const available = Array.from(new Set(
          (Array.isArray(masterRecords) ? masterRecords : [])
            .map(item => typeof item === 'string' ? item : item?.demand_plan_id)
            .filter(value => value && !existing.has(normalize(value)))
        )).sort((a, b) => String(a).localeCompare(String(b)));
        setDemandPlanOptions(available);
        setDemandIdsKey(key);
        setNewItemForm(prev => prev.demandPlanId && !available.includes(prev.demandPlanId)
          ? {...prev, demandPlanId: ''} : prev);
      } catch (err) {
        if (!active) return;
        setDemandPlanOptions([]);
        setDemandIdsError('Unable to load available Demand Plan IDs. Reopen this dialog to retry.');
      } finally {
        if (active) setLoadingDemandIds(false);
      }
    };
    loadItemMasterIds();
    return () => { active = false; };
  }, [filters, initialLoading, isModalOpen]);

  // Dynamic Fetching of Existing Plan IDs for Modal
  useEffect(() => {
    if (!isModalOpen) return;

    let active = true;
    const key = modalContextKey;
    setLoadingModalIds(true);
    setModalIdsKey('');
    setModalIdsError('');
    setExistingForecastPlanIds([]);
    const updateModalExistingIds = async () => {
      try {
        const ids = await fetchExistingDemandPlanIds(filters);
        if (!active) return;
        setExistingForecastPlanIds(ids);
        if (newItemForm.existingDemandPlanId && !ids.includes(newItemForm.existingDemandPlanId)) {
          setNewItemForm(prev => ({...prev, existingDemandPlanId: ''}));
          return;
        }
        let duplicate = false;
        if (newItemForm.demandPlanId && (newItemForm.templateChoice === 'new' || newItemForm.existingDemandPlanId)) {
          const result = await checkPlanningItemCreation({
            ...newItemForm, state: filters.state, brand: filters.brandType,
            chainStatus: filters.chainStatus, premiseType: filters.premiseType,
            topChain: filters.topChain, dateVersion: filters.dateVersion, editScope: filters.state,
          });
          duplicate = result.duplicate;
        }
        if (active) { setIsIdAlreadyExisting(duplicate); setModalIdsKey(key); }
      } catch (err) {
        if (active) setModalIdsError(err.response?.data?.detail || 'Unable to check matching items. Reopen this dialog to retry.');
        console.error('Failed to load modal demand plan IDs:', err);
      } finally {
        if (active) setLoadingModalIds(false);
      }
    };
    updateModalExistingIds();
    return () => { active = false; };
  }, [modalContextKey, isModalOpen]);

  useEffect(() => {
    function handleClickOutside(event) {
      if (yearDropdownRef.current && !yearDropdownRef.current.contains(event.target)) {
        setIsYearDropdownOpen(false);
      }
      if (comboDropdownRef.current && !comboDropdownRef.current.contains(event.target)) {
        setIsComboDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const loadForecastData = useCallback(async (activeVersion) => {
    const requestId = ++forecastRequestRef.current;
    setSelectionWarning('');
    if (!isAnyFilterSelected) {
      selectedIdRef.current = '';
      setLoading(false);
      setGridData([]);
      setSelectedId('');
      setRows([]);
      setAnnualTarget(0);
      return;
    }

    setLoadedFilters(null);
    setPlanType(null);
    setTempTotalInputs({});
    setLoading(true);
    try {
      const payload = {
        state: filters.state || "All",
        chain_status: filters.chainStatus || "All",
        premise_type: filters.premiseType || "All",
        brand: filters.brandType || "All",
        top_chain: filters.topChain || "All",
        date_version: activeVersion || filters.dateVersion || "Latest"
      };

      const resData = await fetchGridData(payload);
      if (requestId !== forecastRequestRef.current) return;
      const items = [...(resData.grid_data || [])].sort((a, b) =>
        String(a?.planning_id || '').localeCompare(String(b?.planning_id || ''), undefined, { sensitivity: 'base', numeric: true })
      );
      setGridData(items);
      setLoadedFilters(filters);
      setLatestLoadTimestamp(resData?.statistics?.latest_load_timestamp || '');

      const requestedId = selectedIdRef.current;
      const currentSelection = requestedId
        ? items.find(item => item.planning_id === requestedId)
        : items[0];
      if (currentSelection) {
        selectedIdRef.current = currentSelection.planning_id;
        setSelectedId(currentSelection.planning_id);
        setAnnualTarget(currentSelection.annualTarget || 0);
        setRows(makeDynamicRows(currentSelection));
      } else {
        setRows([]);
        setAnnualTarget(0);
        if (requestedId) {
          setSelectionWarning(
            `${requestedId} is unavailable for the selected filters. Choose another Planning ID or adjust the filters.`
          );
        } else {
          setSelectedId('');
        }
      }
    } catch (err) {
      if (requestId === forecastRequestRef.current) console.error('Failed to fetch forecast grid:', err);
    } finally {
      if (requestId === forecastRequestRef.current) setLoading(false);
    }
  }, [filters, isAnyFilterSelected]);

  useEffect(() => {
    if (!initialLoading) {
      const timer = setTimeout(() => loadForecastData(filters.dateVersion), 180);
      return () => { clearTimeout(timer); forecastRequestRef.current += 1; };
    }
  }, [filters.state, filters.chainStatus, filters.premiseType, filters.topChain, filters.dateVersion, filters.brandType, initialLoading, loadForecastData]);

  const dynamicYears = useMemo(() => {
    const set = new Set(rows.map(r => r.year));
    return Array.from(set).sort((a, b) => a - b);
  }, [rows]); 

  useEffect(() => {
    if (dynamicYears.length > 0 && tableFilters.years.length === 0) {
      setTableFilters(prev => ({ ...prev, years: dynamicYears }));
    }
  }, [dynamicYears, tableFilters.years.length]);

  const currentDynamicYear = useMemo(() => {
    const now = new Date().getFullYear();
    return dynamicYears.includes(now) ? now : dynamicYears[0] || now;
  }, [dynamicYears]);

  const selectedPlan = useMemo(() => {
    if (loadedFilters !== filters) return null;
    return gridData.find(plan => plan.planning_id === selectedId) || null;
  }, [gridData, selectedId, loadedFilters, filters]);

  const choosePlan = (plan) => {
    if (loadedFilters !== filters) return;
    setSelectionWarning('');
    selectedIdRef.current = plan.planning_id;
    setSelectedId(plan.planning_id);
    setAnnualTarget(plan.annualTarget || 0);
    setRows(makeDynamicRows(plan));
    setPlanType(null);
    setSaved(false);
  };

  const actualCurrentYear = useMemo(() => {
    return rows.filter(r => r.kind === 'Actual' && r.year === currentDynamicYear).reduce((s,r) => s + r.value, 0);
  }, [rows, currentDynamicYear]);

  const forecastCurrentYear = useMemo(() => {
    return rows.filter(r => r.kind === 'Forecast' && r.year === currentDynamicYear).reduce((s,r) => s + r.value, 0);
  }, [rows, currentDynamicYear]);

  const yearTotal = actualCurrentYear + forecastCurrentYear;

  const annualTargetBudget = useMemo(() => {
    return rows
      .filter(r => r.year === currentDynamicYear)
      .reduce((sum, r) => sum + (Number(r.budgetVal) || 0), 0);
  }, [rows, currentDynamicYear]);

  // Tile variance metrics use the monthly Budget values that correspond to the
  // same YTD (Actual) and YTG (Forecast) periods.
  const currentYearTileVariances = useMemo(() => {
    const currentYearRows = rows.filter(r => r.year === currentDynamicYear);
    const actualRows = currentYearRows.filter(r => r.kind === 'Actual');
    const forecastRows = currentYearRows.filter(r => r.kind === 'Forecast');

    const ytdTarget = actualRows.reduce((sum, r) => sum + (Number(r.budgetVal) || 0), 0);
    const ytgTarget = forecastRows.reduce((sum, r) => sum + (Number(r.budgetVal) || 0), 0);

    const ytdVariance = actualCurrentYear - ytdTarget;
    const ytgVariance = forecastCurrentYear - ytgTarget;

    return {
      ytdVariance,
      ytdVariancePercent: ytdTarget !== 0 ? (ytdVariance / ytdTarget) * 100 : null,
      ytgVariance,
      ytgVariancePercent: ytgTarget !== 0 ? (ytgVariance / ytgTarget) * 100 : null
    };
  }, [rows, currentDynamicYear, actualCurrentYear, forecastCurrentYear]);

  const displayedTileVariances = useMemo(() => {
    if (varianceMode === 'budget') return currentYearTileVariances;
    const prior = rows.filter(r => r.year === currentDynamicYear - 1);
    const current = rows.filter(r => r.year === currentDynamicYear);
    const compare = (period) => {
      const currentPeriod = current.filter(r => r.kind === period);
      const priorTotal = currentPeriod.reduce((total, r) => {
        const match = prior.find(p => p.monthIndex === r.monthIndex);
        return total + (match ? Number(match.value) || 0 : 0);
      }, 0);
      const currentTotal = currentPeriod.reduce((total, r) => total + (Number(r.value) || 0), 0);
      const variance = currentTotal - priorTotal;
      return { variance, percent: priorTotal !== 0 ? variance / priorTotal * 100 : null };
    };
    const ytd = compare('Actual');
    const ytg = compare('Forecast');
    return { ytdVariance: ytd.variance, ytdVariancePercent: ytd.percent,
      ytgVariance: ytg.variance, ytgVariancePercent: ytg.percent };
  }, [varianceMode, currentYearTileVariances, rows, currentDynamicYear]);

  const changeForecast = (key, value) => {
    if (!planType || !stateEdit.canEdit) return;
    setRows(prev => prev.map(r => r.key === key && r.kind === 'Forecast' ? { ...r, value: Math.max(0, Number(value) || 0) } : r));
    setSaved(false);
  };

  const handleYearTotalChange = (year, rawVal) => {
    if (!stateEdit.canEdit) return;
    setTempTotalInputs(prev => ({ ...prev, [year]: rawVal }));

    const newTotal = Math.max(0, Number(rawVal) || 0);
    const originalRows = makeDynamicRows(selectedPlan);

    setRows(prev => allocateYearTotal(prev, originalRows, year, newTotal));

    if (year === currentDynamicYear) {
      setAnnualTarget(newTotal);
    }
    setSaved(false);
  };

  useEffect(() => {
    if (planType && !stateEdit.canEdit) setPlanType(null);
  }, [planType, stateEdit.canEdit]);
  useEffect(() => {
    if (!planType && !isModalOpen) stateEdit.release();
  }, [planType, isModalOpen]);

  const isLatestDateVersion = Boolean(latestDateVersion) && filters.dateVersion === latestDateVersion;

  useEffect(() => {
    if (!isLatestDateVersion && planType) {
      setPlanType(null);
      setSaved(false);
    }
  }, [isLatestDateVersion, planType]);

  const clearAllFilters = () => {
    stateEdit.release();
    setFilters({
      state: 'All',
      chainStatus: 'All',
      premiseType: 'All',
      topChain: 'All',
      dateVersion: latestDateVersion,
      brandType: 'All'
    });
    setTableFilters({
      years: [],
      dataCombinations: COMBINATION_OPTIONS.map(c => c.value)
    });
    setIsYearDropdownOpen(false);
    setIsComboDropdownOpen(false);
    setSelectedId('');
    setVarianceMode('budget');
    selectedIdRef.current = '';
    setPlanType(null);
    setSaved(false);
  };

  const switchPlanType = async (type) => {
    if (!selectedPlan || loading || initialLoading) return;
    if (!await stateEdit.ensureEdit()) return;
    setPlanType(type);
    if (selectedPlan) {
      setRows(makeDynamicRows(selectedPlan));
      setAnnualTarget(selectedPlan.annualTarget || 0);
    }
    setSaved(false);
  };

  const resetView = () => {
    stateEdit.release();
    if (selectedPlan) {
      setRows(makeDynamicRows(selectedPlan));
      setAnnualTarget(selectedPlan.annualTarget || 0);
    }
    setPlanType(null);
    setSaved(false);
  };

  const submitPlan = async () => {
    if (!planType || !stateEdit.canEdit || !selectedPlan || forecastSubmitting || importing || loadedFilters !== filters || !isLatestDateVersion) return;
    setForecastSubmitting(true);

    const userEmail = localStorage.getItem('user_email') || 
                      localStorage.getItem('userEmail') || 
                      localStorage.getItem('user') || 
                      'user@company.com';

    const initialRows = makeDynamicRows(selectedPlan);

    const forecastUpdates = rows
      .filter(r => r.kind === 'Forecast')
      .filter(r => {
        const initialCell = initialRows.find(orig => orig.key === r.key);
        const oldVal = initialCell ? Number(initialCell.value) : Number(r.value);
        return Math.abs(oldVal - Number(r.value)) > 0.000001;
      })
      .map((r) => ({
        id: r.id || 0,
        planning_id: selectedPlan.planning_id,
        state: selectedPlan.state,
        chain_status: selectedPlan.chain_status,
        date: `${r.year}-${String(r.monthIndex + 1).padStart(2, '0')}-01`,
        forecast_qty_9l: r.value,
        date_version: filters.dateVersion,
        premise_type: selectedPlan.premise_type,
        brand: selectedPlan.brand,
        top_chain: selectedPlan.top_chain,
        adjustment_factor: 1.0
      }));
    const changelogEntries = rows
      .filter(r => r.kind === 'Forecast')
      .map(r => {
        const initialCell = initialRows.find(orig => orig.key === r.key);
        const oldVal = initialCell ? initialCell.value : r.value;
        const fcstDate = `${r.year}-${String(r.monthIndex + 1).padStart(2, '0')}-01`;

        return {
          user: userEmail,
          item: selectedPlan.planning_id,
          old_value: oldVal,
          new_value: r.value,
          fcst_date: fcstDate,
          state: selectedPlan.state,
          chain_status: selectedPlan.chain_status,
          date_version: filters.dateVersion,
          premise_type: selectedPlan.premise_type,
          top_chain: selectedPlan.top_chain
        };
      })
      .filter(entry => entry.old_value !== entry.new_value);

    if (changelogEntries.length === 0) {
      changelogEntries.push({
        user: userEmail,
        item: selectedPlan.planning_id,
        old_value: selectedPlan.annualTarget || 0,
        new_value: annualTarget,
        fcst_date: new Date().toISOString().split('T')[0],
        state: selectedPlan.state,
        chain_status: selectedPlan.chain_status,
        date_version: filters.dateVersion,
        premise_type: selectedPlan.premise_type,
        top_chain: selectedPlan.top_chain
      });
    }

    const payload = {
      plan_by: planType,
      plan_by_month: planType === 'month',
      selected_state: filters.state,
      plan_type: planType,
      brand: filters.brandType,
      premise_type: filters.premiseType,
      chain_status: filters.chainStatus,
      top_chain: filters.topChain,
      adjustments: changelogEntries,
      items_to_update: forecastUpdates
    };

    try {
      const submitResponse = await submitForecastAdjustments(payload);
      const savedVersion = submitResponse?.details?.date_version;
      const savedLoadTimestamp = submitResponse?.details?.load_timestamp;

      setSaved(true);
      if (savedLoadTimestamp) {
        setLatestLoadTimestamp(savedLoadTimestamp);
      }

      if (savedVersion) {
        setFilterOptions(prev => ({
          ...prev,
          versions: Array.from(new Set([savedVersion, ...(prev.versions || [])])).sort().reverse()
        }));
        setFilters(prev => ({ ...prev, dateVersion: savedVersion }));
        await loadForecastData(savedVersion);
      } else {
        await loadForecastData(filters.dateVersion);
      }
    } catch (error) {
      const detailMessage = error?.response?.data?.detail 
        ? JSON.stringify(error.response.data.detail) 
        : error.message;
      console.error("Submission failed:", detailMessage);
      alert(`Submission failed: ${detailMessage}`);
    } finally {
      setForecastSubmitting(false);
    }
  };

  const toggleYearSelection = (year) => {
    setTableFilters(prev => {
      const exists = prev.years.includes(year);
      return {
        ...prev,
        years: exists ? prev.years.filter(y => y !== year) : [...prev.years, year].sort((a, b) => a - b)
      };
    });
  };

  const toggleAllYears = () => {
    setTableFilters(prev => ({
      ...prev,
      years: prev.years.length === dynamicYears.length ? [] : [...dynamicYears]
    }));
  };

  const toggleComboSelection = (val) => {
    setTableFilters(prev => {
      const exists = prev.dataCombinations.includes(val);
      return {
        ...prev,
        dataCombinations: exists 
          ? prev.dataCombinations.filter(c => c !== val) 
          : [...prev.dataCombinations, val]
      };
    });
  };

  const toggleAllCombos = () => {
    setTableFilters(prev => ({
      ...prev,
      dataCombinations: prev.dataCombinations.length === COMBINATION_OPTIONS.length 
        ? [] 
        : COMBINATION_OPTIONS.map(c => c.value)
    }));
  };

  const exportMetadata = {
    'Planning ID': selectedId,
    'State': filters.state,
    'Chain Status': filters.chainStatus,
    'Premise Type': filters.premiseType,
    'Top Chain': filters.topChain,
    'Brand': filters.brandType,
    'Date Version': filters.dateVersion,
    'Years': tableFilters.years.join(', '),
    'View': tableFilters.dataCombinations.map(value => COMBINATION_OPTIONS.find(option => option.value === value)?.label || value).join(', '),
    'Variance comparison': varianceMode === 'budget' ? 'Current Year (vBUD)' : 'Prior Year (vPY)',
    'Values': planType ? 'Displayed values including unsaved edits' : 'Displayed values',
    'Units': '9L cases; variance percentage rows are percentages'
  };
  const exportMatrixButton = <ExportMatrixButton tableRef={matrixTableRef} title="Monthly Forecast Matrix" filename={`Forecast_${selectedId || 'Matrix'}`} metadata={exportMetadata} disabled={loadedFilters !== filters || loading || initialLoading || forecastSubmitting || importing || !rows.length || !tableFilters.years.length} />;

  const handleOpenModal = () => {
    setModalIdsKey('');
    setModalIdsError('');
    setIsModalOpen(true);
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setNewItemForm({
      demandPlanId: '',
      templateChoice: 'existing',
      existingDemandPlanId: ''
    });
  };

  const handleCreateNewItem = async (e) => {
    e.preventDefault();
    if (submittingModal || !demandIdsReady || duplicateCheckPending || modalIdsError || isIdAlreadyExisting) return;

    if (!newItemForm.demandPlanId) {
      alert("Please fill in all required fields.");
      return;
    }

    if (newItemForm.templateChoice === 'existing' && !newItemForm.existingDemandPlanId) {
      alert("Please select an Existing Demand Plan ID.");
      return;
    }

    if (!await stateEdit.ensureEdit()) return;
    setSubmittingModal(true);
    try {
      await createNewPlanningItem({
        ...newItemForm,
        state: filters.state, brand: filters.brandType,
        chainStatus: filters.chainStatus, premiseType: filters.premiseType,
        topChain: filters.topChain,
        editScope: filters.state,
        dateVersion: filters.dateVersion || latestDateVersion
      });
      alert(`Successfully created demand plan ID: ${newItemForm.demandPlanId}`);
      handleCloseModal();

      setFilters(prev => ({...prev}));
    } catch (err) {
      console.error("Failed to create new item:", err);
      alert(`Error creating item: ${err.message}`);
    } finally {
      setSubmittingModal(false);
    }
  };

  const visibleYears = dynamicYears.filter(year => tableFilters.years.includes(year));

  const canImport = isLatestDateVersion && loadedFilters === filters && !loading && !initialLoading
    && !forecastSubmitting && Boolean(selectedPlan) && rows.some(row => row.kind === 'Forecast');
  useEffect(() => {
    importContextRef.current = {rows, filters, selectedPlan, canImport, tableFilters, planType};
    return () => { importContextRef.current = null; };
  }, [rows, filters, selectedPlan, canImport, tableFilters, planType]);

  const importForecast = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canImport || importing) return;
    const context = importContextRef.current;
    setImporting(true);
    try {
      const workbook = await readImportWorkbook(file);
      if (context !== importContextRef.current) {
        throw new Error('The dashboard selection or values changed while reading the workbook. Please import again.');
      }
      const result = applyMatrixWorkbook(workbook, exportMetadata, rows, makeDynamicRows(selectedPlan), visibleYears);
      if (result.changedMonths) {
        if (!await stateEdit.ensureEdit()) return;
        if (context !== importContextRef.current) throw new Error('The dashboard changed. Please import again.');
        setRows(result.nextRows);
        setPlanType('month');
        setTempTotalInputs({});
        setSaved(false);
      }
      const changes = result.changedMonths
        ? `${result.changedMonths} forecast month(s) updated in edit mode. Review the matrix, then click Submit Forecast to save.`
        : 'No forecast values changed.';
      const ignored = result.ignoredActuals ? `\n${result.ignoredActuals} Actuals edit(s) ignored.` : '';
      const allocated = result.totalYears ? `\nWeightage applied to ${result.totalYears} edited annual total(s).` : '';
      alert(changes + ignored + allocated);
    } catch (error) {
      alert(`Import failed. ${error.message}`);
    } finally {
      setImporting(false);
    }
  };

  const importMatrixButton = (
    <button type="button" className="matrix-export-button" disabled={!canImport || importing}
      title={isLatestDateVersion ? 'Import an edited Dashboard workbook' : 'Select the latest Date Version to import'}
      onClick={() => importInputRef.current?.click()}>
      {importing ? 'Importing…' : 'Import Excel'}
    </button>
  );

  useEffect(() => {
    const onEscape = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat) return;
      // Let the expanded matrix handle its existing Escape-to-close behavior.
      if (matrixExpanded) return;
      event.preventDefault();
      if (isModalOpen) {
        if (!submittingModal) handleCloseModal();
        return;
      }
      if (!forecastSubmitting && !submittingModal && !importing) clearAllFilters();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  });

  const isRowVisible = (rowKind, rowType) => {
    const selectedCombos = tableFilters.dataCombinations;
    if (selectedCombos.length === 0) return false;

    if (selectedCombos.includes('actual_forecast') && rowType === 'main') return true;
    if (selectedCombos.includes('actual_only') && rowKind === 'Actual' && rowType === 'main') return true;
    if (selectedCombos.includes('forecast_only') && rowKind === 'Forecast' && rowType === 'main') return true;
    if (selectedCombos.includes('pre_forecast_only') && rowType === 'pre_forecast') return true;
    if (selectedCombos.includes('budget_only') && rowType === 'budget') return true;

    return false;
  };

  return (
    <main className="forecast-dashboard" style={{ position: 'relative' }}>
      <input ref={importInputRef} type="file" accept=".xlsx" hidden onChange={importForecast} />
      {forecastSubmitting && <div className="page-loading-overlay" role="status" aria-live="polite"><div className="page-loading-content"><div className="page-loading-spinner"/><strong>Submitting Forecast...</strong><span>Please wait while your forecast is being saved.</span></div></div>}
      
      {initialLoading && (
        <div className="full-loader-overlay">
          <div className="spinner-lg"></div>
          <h2>Loading Demand Forecast Engine...</h2>
          <p>Fetching initial filters and forecast matrices from database.</p>
        </div>
      )}

      {!initialLoading && loading && (
        <div className="loader-overlay">
          <div className="spinner"></div>
          <p>Updating dataset...</p>
        </div>
      )}

      <header className="page-heading">
        <div>
          <span className="eyebrow">Commercial Planning</span>
          <h1>Forecast Planning</h1>
          <p>Review actuals and forecasts dynamically fed from your database.</p>
        </div>
        <div className="mode-area">
          <span className={`view-badge ${!planType ? 'active' : ''}`}>{!planType ? 'View Mode' : 'Edit Mode'}</span>
          {isLatestDateVersion && (
            <div className="mode-switch" aria-label="Planning mode">
              <button className={planType === 'month' ? 'active' : ''} disabled={!selectedPlan || loading || initialLoading} onClick={() => switchPlanType('month')}>Plan by Month</button>
              <button className={planType === 'year' ? 'active' : ''} disabled={!selectedPlan || loading || initialLoading} onClick={() => switchPlanType('year')}>Plan by Year</button>
            </div>
          )}
        </div>
      </header>

      {stateEdit.message && <div role="status" className="summary-error">{stateEdit.message}</div>}
      {selectionWarning && <div className="summary-error" role="alert">{selectionWarning}</div>}
      <section className="filter-card">
        <div className="filter-title">
          <span>Filters</span>
          <div className="filter-title-actions">
            <small>{loading || initialLoading ? 'Connecting...' : 'Synced to Database'}</small>
            <button type="button" className="clear-filters-btn" onClick={clearAllFilters} disabled={loading || initialLoading}>Clear Filters</button>
          </div>
        </div>
        <div className="filter-grid">
          <PlanningFilter label="State" value={filters.state} options={filterOptions.states} onChange={v => setFilters(prev => ({ ...prev, state: v }))} disabled={loading || initialLoading} />
          <PlanningFilter label="Chain Status" value={filters.chainStatus} options={filterOptions.chainStatuses} onChange={v => setFilters(prev => ({ ...prev, chainStatus: v }))} disabled={loading || initialLoading} />
          <PlanningFilter label="Premise Type" value={filters.premiseType} options={filterOptions.premiseTypes} onChange={v => setFilters(prev => ({ ...prev, premiseType: v }))} disabled={loading || initialLoading} />
          <PlanningFilter label="Top Chain" value={filters.topChain} options={filterOptions.topChains} onChange={v => setFilters(prev => ({ ...prev, topChain: v }))} disabled={loading || initialLoading} />
          <PlanningFilter label="Date Version" value={filters.dateVersion} options={filterOptions.versions} onChange={v => setFilters(prev => ({ ...prev, dateVersion: v }))} required clearValue={latestDateVersion} disabled={loading || initialLoading} />
          <PlanningFilter label="Brand Type" value={filters.brandType} options={filterOptions.brands} onChange={v => setFilters(prev => ({ ...prev, brandType: v }))} disabled={loading || initialLoading} />
        </div>
      </section>

      <section className="workspace">
        <aside className="planning-sidebar">
          <div className="panel-heading">
            <div>
              <span>Planning IDs</span>
              <small>{gridData.length} total</small>
            </div>
            <button className="new-item-btn" onClick={handleOpenModal}>
              + New Item
            </button>
          </div>
          <div className="planning-list">
            {gridData.map(plan => (
              <button 
                key={plan.planning_id} 
                onClick={() => choosePlan(plan)} 
                className={`plan-card ${selectedId === plan.planning_id ? 'selected' : ''}`}
              >
                <div className="plan-id-tag">{plan.planning_id}</div>
              </button>
            ))}
            {(!gridData.length || !isAnyFilterSelected) && !initialLoading && (
              <div className="empty-state">
                {!isAnyFilterSelected 
                  ? "Select top filter(s) to view planning IDs." 
                  : "No planning IDs match the selected filters."}
              </div>
            )}
          </div>
        </aside>

        {isAnyFilterSelected && selectedPlan ? (
          <section className="planning-main">
            <div className="selection-header">
              <div>
                <span className="eyebrow">Selected Planning ID</span>
                <h2>{selectedPlan.planning_id}</h2>
                <p>{selectedPlan.brand} · {selectedPlan.state} · {selectedPlan.premise_type}</p>
              </div>
              <div className="version-chip">
                <span>Version</span>
                <strong>{filters.dateVersion}</strong>
                {latestLoadTimestamp && <small>Loaded {latestLoadTimestamp}</small>}
              </div>
            </div>

            <div className="summary-strip">
              <Metric
                label={`Actuals ${currentDynamicYear}`}
                value={formatDisplayNumber(actualCurrentYear)}
                suffix="9L"
                details={[
                  { label: varianceMode === 'budget' ? 'YTD vBUD' : 'YTD vPY', value: formatDisplayNumber(displayedTileVariances.ytdVariance) },
                  { label: varianceMode === 'budget' ? 'YTD vBUD %' : 'YTD vPY %', value: displayedTileVariances.ytdVariancePercent === null ? '—' : formatDisplayPercent(displayedTileVariances.ytdVariancePercent) }
                ]}
              />
              <Metric
                label={`Forecast ${currentDynamicYear}`}
                value={formatDisplayNumber(forecastCurrentYear)}
                suffix="9L"
                details={[
                  { label: varianceMode === 'budget' ? 'YTG vBUD' : 'YTG vPY', value: formatDisplayNumber(displayedTileVariances.ytgVariance) },
                  { label: varianceMode === 'budget' ? 'YTG vBUD %' : 'YTG vPY %', value: displayedTileVariances.ytgVariancePercent === null ? '—' : formatDisplayPercent(displayedTileVariances.ytgVariancePercent) }
                ]}
              />
              <Metric label={`${currentDynamicYear} Total`} value={formatDisplayNumber(yearTotal)} suffix="9L" emphasize />
              <Metric label="Annual Target" value={formatDisplayNumber(annualTargetBudget)} suffix="9L" />
            </div>

            <div className="variance-toggle" role="group" aria-label="Variance comparison">
              <span>Variance comparison</span>
              <button type="button" aria-pressed={varianceMode === 'budget'} className={varianceMode === 'budget' ? 'selected' : ''} onClick={() => setVarianceMode('budget')}>Variance to Budget</button>
              <button type="button" aria-pressed={varianceMode === 'prior'} className={varianceMode === 'prior' ? 'selected' : ''} onClick={() => setVarianceMode('prior')}>Variance to Prior Year</button>
            </div>
            <div className="forecast-view-controls">
              <div>
                <span className="eyebrow">Forecast Matrix Filters</span>
                <strong>Filter Matrix by Year and Data Combinations</strong>
              </div>
              <div className="table-filter-group flex-row">
                
                <div className="custom-multiselect-container" ref={yearDropdownRef}>
                  <div className="filter-heading"><span className="filter-label-title">Year Filter</span><ClearFilterButton label="Year Filter" onClear={() => setTableFilters(previous => ({...previous, years: dynamicYears}))}/></div>
                  <div 
                    className="multiselect-trigger" 
                    onClick={() => {
                      setIsYearDropdownOpen(!isYearDropdownOpen);
                      setIsComboDropdownOpen(false);
                    }}
                  >
                    <span>
                      {tableFilters.years.length === 0 
                        ? 'Select Years' 
                        : tableFilters.years.length === dynamicYears.length 
                          ? 'All Years' 
                          : `${tableFilters.years.length} Selected`}
                    </span>
                    <span className="arrow">{isYearDropdownOpen ? '▲' : '▼'}</span>
                  </div>

                  {isYearDropdownOpen && (
                    <div className="multiselect-dropdown">
                      <label className="multiselect-option header-option">
                        <input 
                          type="checkbox" 
                          checked={tableFilters.years.length === dynamicYears.length && dynamicYears.length > 0} 
                          onChange={toggleAllYears} 
                        />
                        <span><strong>(Select All)</strong></span>
                      </label>
                      <hr style={{ margin: '4px 0', border: 'none', borderTop: '1px solid #e2e8f0' }} />
                      {dynamicYears.map(year => (
                        <label key={year} className="multiselect-option">
                          <input 
                            type="checkbox" 
                            checked={tableFilters.years.includes(year)} 
                            onChange={() => toggleYearSelection(year)} 
                          />
                          <span>{year}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                <div className="custom-multiselect-container" ref={comboDropdownRef}>
                  <div className="filter-heading"><span className="filter-label-title">View Combination Filter</span><ClearFilterButton label="View Combination Filter" onClear={() => setTableFilters(previous => ({...previous, dataCombinations: COMBINATION_OPTIONS.map(option => option.value)}))}/></div>
                  <div 
                    className="multiselect-trigger" 
                    onClick={() => {
                      setIsComboDropdownOpen(!isComboDropdownOpen);
                      setIsYearDropdownOpen(false);
                    }}
                  >
                    <span>
                      {tableFilters.dataCombinations.length === 0 
                        ? 'Select Combinations' 
                        : tableFilters.dataCombinations.length === COMBINATION_OPTIONS.length 
                          ? 'All Combinations' 
                          : `${tableFilters.dataCombinations.length} Selected`}
                    </span>
                    <span className="arrow">{isComboDropdownOpen ? '▲' : '▼'}</span>
                  </div>

                  {isComboDropdownOpen && (
                    <div className="multiselect-dropdown">
                      <label className="multiselect-option header-option">
                        <input 
                          type="checkbox" 
                          checked={tableFilters.dataCombinations.length === COMBINATION_OPTIONS.length} 
                          onChange={toggleAllCombos} 
                        />
                        <span><strong>(Select All)</strong></span>
                      </label>
                      <hr style={{ margin: '4px 0', border: 'none', borderTop: '1px solid #e2e8f0' }} />
                      {COMBINATION_OPTIONS.map(opt => (
                        <label key={opt.value} className="multiselect-option">
                          <input 
                            type="checkbox" 
                            checked={tableFilters.dataCombinations.includes(opt.value)} 
                            onChange={() => toggleComboSelection(opt.value)} 
                          />
                          <span>{opt.label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

              </div>
            </div>

            <div className="matrix-note">
              <div><strong>{planType ? 'Editing enabled' : 'Normal view mode'}</strong><span>{planType === 'year' ? ' Inline total editing enabled.' : planType === 'month' ? ' Monthly forecast input enabled.' : ' Select a planning mode to edit.'}</span></div>
              <div className="legend">
                <span></span>
                <span></span>
                <span></span> 
                <span></span>
              </div>
            {exportMatrixButton}
            {importMatrixButton}
            <button type="button" className="matrix-expand-button" ref={expandButtonRef} onClick={() => setMatrixExpanded(true)} title="Expand forecast matrix" aria-label="Expand forecast matrix">⛶</button>
            </div>


            <div className={matrixExpanded ? 'matrix-dialog-overlay' : ''}>
            <div ref={matrixDialogRef} className={matrixExpanded ? 'matrix-dialog' : ''} role={matrixExpanded ? 'dialog' : undefined} aria-modal={matrixExpanded ? true : undefined} aria-label={matrixExpanded ? 'Expanded monthly forecast matrix' : undefined}>
            {matrixExpanded && <header className="matrix-dialog-header"><div><strong>{selectedId} — Monthly Forecast</strong><p>All 12 months · Changes use the same forecast inputs</p></div><div className="matrix-dialog-actions">{exportMatrixButton}{importMatrixButton}<button type="button" onClick={() => setMatrixExpanded(false)} aria-label="Close expanded matrix">Close ×</button></div></header>}
            <div className="forecast-matrix-wrap">
              <table className="forecast-matrix" ref={matrixTableRef}>
                <thead>
                  <tr>
                    <th className="year-col">Year / Type</th>
                    {MONTHS.map(m => <th key={m}>{m}</th>)}
                    <th className="year-total">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleYears.map(year => {
                    const yearRows = rows.filter(r => r.year === year);
                    
                    const isEditableYear = planType === 'year' && stateEdit.canEdit && year >= currentDynamicYear;
                    const prevForecastRows = yearRows.filter(r => r.previouslyForecasted !== null);
                    const prevTotal = prevForecastRows.reduce((s, r) => s + (r.previouslyForecasted || 0), 0);

                    const budgetRows = yearRows.filter(r => r.budgetVal !== null);
                    const budgetTotal = budgetRows.reduce((s, r) => s + (r.budgetVal || 0), 0);
                    const isCurrentYear = year === currentDynamicYear;

                    const showMainRow = isRowVisible('Actual', 'main') || isRowVisible('Forecast', 'main');
                    const showPrevRow = isRowVisible('', 'pre_forecast') && prevForecastRows.length > 0;
                    const showBudgetRow = isRowVisible('', 'budget') && budgetRows.length > 0 && year === currentDynamicYear;

                    const mainTotal = yearRows
                      .filter(r => {
                        const combos = tableFilters.dataCombinations;
                        if (combos.includes('actual_only') && !combos.includes('forecast_only')) return r.kind === 'Actual';
                        if (combos.includes('forecast_only') && !combos.includes('actual_only')) return r.kind === 'Forecast';
                        return true;
                      })
                      .reduce((s, r) => s + r.value, 0);

                    // Variances intentionally use the same rounded values shown in the UI.
                    // vBUD = Consensus - Budget; vPY = Consensus - Prior Year.
                    const consensusTotal = yearRows.reduce((s, r) => s + r.value, 0);
                    const displayedBudgetTotal = roundDisplayValue(budgetTotal);
                    const displayedConsensusTotal = roundDisplayValue(consensusTotal);
                    const vBudTotal = displayedConsensusTotal - displayedBudgetTotal;
                    const vBudPercentTotal = displayedBudgetTotal !== 0
                      ? (vBudTotal / displayedBudgetTotal) * 100
                      : null;

                    const priorYearRows = rows.filter(r => r.year === year - 1);
                    const priorYearTotal = priorYearRows.reduce((s, r) => s + r.value, 0);
                    const displayedPriorYearTotal = roundDisplayValue(priorYearTotal);
                    const vPyTotal = displayedConsensusTotal - displayedPriorYearTotal;
                    const vPyPercentTotal = displayedPriorYearTotal !== 0
                      ? (vPyTotal / displayedPriorYearTotal) * 100
                      : null;

                    const showVBud = varianceMode === "budget" && isCurrentYear && budgetRows.length > 0 && tableFilters.dataCombinations.includes('variance_budget');
                    const showVPy = varianceMode === "prior" && isCurrentYear && priorYearRows.length > 0 && tableFilters.dataCombinations.includes('variance_prior_year');

                    return (
                      <React.Fragment key={year}>
                        {showMainRow && (
                          <tr>
                            <th className="year-cell">
                              {year === currentDynamicYear || year === currentDynamicYear + 1 ? `Consensus (${year})` : year}
                            </th>
                            {MONTHS.map((month, idx) => {
                              const row = yearRows.find(r => r.monthIndex === idx);
                              if (!row || !isRowVisible(row.kind, 'main')) {
                                return <td key={`${year}-${month}`} className="filtered-cell"><span>—</span></td>;
                              }
                              return (
                                <td key={`${year}-${month}`} className={row.kind === 'Actual' ? 'actual-cell' : 'forecast-cell'}>
                                  <span className={`cell-tag ${row.kind.toLowerCase()}`}>{row.kind === 'Actual' ? 'Actuals' : 'Forecast'}</span>
                                  {row.kind === 'Forecast' && planType === 'month' && stateEdit.canEdit ?
                                    <ForecastNumberInput label={`${month} ${year} Forecast`} value={row.value} onChange={value => changeForecast(row.key, value)} />
                                    : <strong>{formatDisplayNumber(row.value)}</strong>}
                                </td>
                              );
                            })}
                            <td className="year-total">
                              {isEditableYear ? (
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  className="inline-total-input"
                                  aria-label={`Total ${year}`}
                                  value={tempTotalInputs[year] !== undefined ? tempTotalInputs[year] : mainTotal.toFixed(2)}
                                  onChange={e => handleYearTotalChange(year, e.target.value)}
                                  onBlur={() => {
                                    setTempTotalInputs(prev => {
                                      const next = { ...prev };
                                      delete next[year];
                                      return next;
                                    });
                                  }}
                                />
                              ) : (
                                <strong>{formatDisplayNumber(mainTotal)}</strong>
                              )}
                              <span>Total 9L</span>
                            </td>
                          </tr>
                        )}

                        {showPrevRow && (
                          <tr className="prev-forecast-row">
                            <th className="year-cell prev-label">Statistical Forecast ({year})</th>
                            {MONTHS.map((month, idx) => {
                              const row = yearRows.find(r => r.monthIndex === idx);
                              const prevVal = row ? row.previouslyForecasted : null;
                              return (
                                <td key={`prev-${year}-${month}`} className="prev-forecast-cell">
                                  {prevVal !== null ? (
                                    <>
                                      <span className="cell-tag previous">Stat-Fcst</span>
                                      <span className="prev-value">{formatDisplayNumber(prevVal)}</span>
                                    </>
                                  ) : <span>—</span>}
                                </td>
                              );
                            })}
                            <td className="year-total prev-total">
                              <strong>{formatDisplayNumber(prevTotal)}</strong>
                              <span>Statistical Forecast</span>
                            </td>
                          </tr>
                        )}

                        {showBudgetRow && (
                          <tr className="budget-row">
                            <th className="year-cell budget-label">{`Budget (${year})`}</th>
                            {MONTHS.map((month, idx) => {
                              const row = yearRows.find(r => r.monthIndex === idx);
                              const bVal = row ? row.budgetVal : null;
                              return (
                                <td key={`budget-${year}-${month}`} className="budget-cell">
                                  {bVal !== null ? (
                                    <>
                                      <span className="cell-tag budget">Budget</span>
                                      <span className="budget-value">{formatDisplayNumber(bVal)}</span>
                                    </>
                                  ) : <span>—</span>}
                                </td>
                              );
                            })}
                            <td className="year-total budget-total">
                              <strong>{formatDisplayNumber(budgetTotal)}</strong>
                              <span>Budget</span>
                            </td>
                          </tr>
                        )}

                        {showVBud && (
                          <tr className="variance-row">
                            <th className="year-cell variance-label">vBUD ({year})</th>
                            {MONTHS.map((month, idx) => {
                              const row = yearRows.find(r => r.monthIndex === idx);
                              const bVal = row?.budgetVal;
                              const displayedBudget = bVal !== null && bVal !== undefined ? roundDisplayValue(bVal) : null;
                              const displayedConsensus = roundDisplayValue(row?.value || 0);
                              const variance = displayedBudget !== null ? displayedConsensus - displayedBudget : null;
                              return (
                                <td key={`vbud-${year}-${month}`} className="variance-cell">
                                  {variance !== null ? <strong>{formatDisplayNumber(variance)}</strong> : <span>—</span>}
                                </td>
                              );
                            })}
                            <td className="year-total variance-total">
                              <strong>{formatDisplayNumber(vBudTotal)}</strong>
                              <span>Consensus - Budget</span>
                            </td>
                          </tr>
                        )}

                        {showVBud && (
                          <tr className="variance-percent-row">
                            <th className="year-cell variance-percent-label">vBUD % ({year})</th>
                            {MONTHS.map((month, idx) => {
                              const row = yearRows.find(r => r.monthIndex === idx);
                              const bVal = row?.budgetVal;
                              const displayedBudget = bVal !== null && bVal !== undefined ? roundDisplayValue(bVal) : null;
                              const displayedConsensus = roundDisplayValue(row?.value || 0);
                              const variancePercent = displayedBudget !== null && displayedBudget !== 0
                                ? ((displayedConsensus - displayedBudget) / displayedBudget) * 100
                                : null;
                              return (
                                <td key={`vbud-pct-${year}-${month}`} className="variance-percent-cell">
                                  {variancePercent !== null ? <strong>{formatDisplayPercent(variancePercent)}</strong> : <span>—</span>}
                                </td>
                              );
                            })}
                            <td className="year-total variance-percent-total">
                              <strong>{vBudPercentTotal !== null ? formatDisplayPercent(vBudPercentTotal) : '—'}</strong>
                              <span>vBUD %</span>
                            </td>
                          </tr>
                        )}

                        {showVPy && (
                          <tr className="variance-row">
                            <th className="year-cell variance-label">vPY</th>
                            {MONTHS.map((month, idx) => {
                              const row = yearRows.find(r => r.monthIndex === idx);
                              const priorRow = priorYearRows.find(r => r.monthIndex === idx);
                              const displayedConsensus = roundDisplayValue(row?.value || 0);
                              const displayedPriorYear = priorRow ? roundDisplayValue(priorRow.value) : null;
                              const variance = displayedPriorYear !== null ? displayedConsensus - displayedPriorYear : null;
                              return (
                                <td key={`vpy-${year}-${month}`} className="variance-cell">
                                  {variance !== null ? <strong>{formatDisplayNumber(variance)}</strong> : <span>—</span>}
                                </td>
                              );
                            })}
                            <td className="year-total variance-total">
                              <strong>{formatDisplayNumber(vPyTotal)}</strong>
                              <span>Consensus - Prior Year</span>
                            </td>
                          </tr>
                        )}

                        {showVPy && (
                          <tr className="variance-percent-row">
                            <th className="year-cell variance-percent-label">vPY %</th>
                            {MONTHS.map((month, idx) => {
                              const row = yearRows.find(r => r.monthIndex === idx);
                              const priorRow = priorYearRows.find(r => r.monthIndex === idx);
                              const displayedConsensus = roundDisplayValue(row?.value || 0);
                              const displayedPriorYear = priorRow ? roundDisplayValue(priorRow.value) : null;
                              const variancePercent = displayedPriorYear !== null && displayedPriorYear !== 0
                                ? ((displayedConsensus - displayedPriorYear) / displayedPriorYear) * 100
                                : null;
                              return (
                                <td key={`vpy-pct-${year}-${month}`} className="variance-percent-cell">
                                  {variancePercent !== null ? <strong>{formatDisplayPercent(variancePercent)}</strong> : <span>—</span>}
                                </td>
                              );
                            })}
                            <td className="year-total variance-percent-total">
                              <strong>{vPyPercentTotal !== null ? formatDisplayPercent(vPyPercentTotal) : '—'}</strong>
                              <span>vPY %</span>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            </div>
            </div>
            <footer className="action-bar">
              <div className="save-note">{saved ? '✓ Submitted successfully to backend.' : planType ? 'Editing active. Submit when finished.' : 'View Mode.'}</div>
              <div className="actions">
                <button className="secondary" onClick={resetView}>Reset / View Mode</button>
                <button className="primary" disabled={!planType || !stateEdit.canEdit || forecastSubmitting || importing || loadedFilters !== filters || !isLatestDateVersion} onClick={submitPlan}>Submit Forecast</button>
              </div>
            </footer>
          </section>
        ) : (
          <section className="planning-main flex-center">
            <div className="empty-state-card">
              <h3>{isAnyFilterSelected ? 'Choose a Planning ID' : 'No Filters Selected'}</h3>
              <p>{isAnyFilterSelected
                ? 'Select an available Planning ID from the list, or adjust the filters to find your item.'
                : 'Please select at least one top filter (State, Chain Status, Premise Type, Top Chain, or Brand) to view demand forecast records.'}</p>
            </div>
          </section>
        )}
      </section>

      {/* NEW ITEM MODAL */}
      {isModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content">
            <div className="modal-header">
              <h3>Add New Planning Item</h3>
              <button className="close-btn" onClick={handleCloseModal}>&times;</button>
            </div>
            
            <form onSubmit={handleCreateNewItem} className="modal-body">
              <div className="form-group">
                <label>Demand Plan ID</label>
                <select 
                  value={newItemForm.demandPlanId}
                  disabled={!demandIdsReady || submittingModal}
                  onChange={e => setNewItemForm({ ...newItemForm, demandPlanId: e.target.value })}
                  required
                >
                  <option value="">{!demandIdsReady && !demandIdsError ? 'Loading available IDs...' : demandPlanOptions.length ? 'Select Demand Plan ID' : 'No available Demand Plan IDs for these filters'}</option>
                  {demandPlanOptions.map(id => (
                    <option key={id} value={id}>{id}</option>
                  ))}
                </select>
                {demandIdsError && <p role="alert" className="summary-error">{demandIdsError}</p>}
                {isIdAlreadyExisting && (
                  <p style={{ color: '#dc2626', fontSize: '12px', marginTop: '4px', fontWeight: '500' }}>
                    ⚠️ Warning: The item already exists for all matching Dashboard combinations and months.
                  </p>
                )}
              </div>

              <p className="modal-filter-context">
                Uses Dashboard filters: State: {filters.state} · Brand: {filters.brandType} ·
                Chain Status: {filters.chainStatus} · Premise Type: {filters.premiseType} ·
                Top Chain: {filters.topChain} · DateVersion: {filters.dateVersion}
              </p>

              <div className="form-group">
                <label>Template Choice</label>
                <div className="radio-group">
                  <label className="radio-label">
                    <input 
                      type="radio" 
                      name="templateChoice" 
                      value="new" 
                      checked={newItemForm.templateChoice === 'new'}
                      onChange={e => setNewItemForm({ ...newItemForm, templateChoice: e.target.value })}
                    />
                    <span>New Template Choice</span>
                  </label>
                  
                  <label className="radio-label">
                    <input 
                      type="radio" 
                      name="templateChoice" 
                      value="existing" 
                      checked={newItemForm.templateChoice === 'existing'}
                      onChange={e => setNewItemForm({ ...newItemForm, templateChoice: e.target.value })}
                    />
                    <span>Existing Template Choice</span>
                  </label>
                </div>
              </div>

              {newItemForm.templateChoice === 'existing' && (
                <div className="form-group conditional-group">
                  <label>Existing Demand Plan ID (matching Dashboard filters)</label>
                  <select 
                    value={newItemForm.existingDemandPlanId}
                    onChange={e => setNewItemForm({ ...newItemForm, existingDemandPlanId: e.target.value })}
                    required
                    disabled={loadingModalIds}
                  >
                    <option value="">
                      {loadingModalIds ? "Loading matching IDs..." : "Select Existing Demand Plan ID"}
                    </option>
                    {existingForecastPlanIds.map(id => (
                    <option key={id} value={id}>{id}</option>
                    ))}
                  </select>
                </div>
              )}

              {modalIdsError && <p role="alert" className="summary-error">{modalIdsError}</p>}
              {duplicateCheckPending && <p role="status">Checking existing items…</p>}
              <div className="modal-footer">
                <button type="button" className="secondary" onClick={handleCloseModal} disabled={submittingModal}>
                  Cancel
                </button>
                <button type="submit" className="primary" disabled={submittingModal || !demandIdsReady || duplicateCheckPending || !!modalIdsError || isIdAlreadyExisting || !newItemForm.demandPlanId || (newItemForm.templateChoice === 'existing' && !newItemForm.existingDemandPlanId)}>
                  {submittingModal ? 'Creating...' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </main>
  );
}


function Metric({ label, value, suffix, emphasize, details = [] }) { 
  return (
    <div className={`metric ${emphasize ? 'emphasize' : ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{suffix}</small>
      {details.length > 0 && (
        <div className="metric-details">
          {details.map(detail => (
            <div className="metric-detail" key={detail.label}>
              <span>{detail.label}</span>
              <b>{detail.value}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  ); 
}
export default Dashboard;