import React, { useState, useMemo, useRef, useEffect } from 'react';
import * as XLSX from 'xlsx';
import {
  Presentation as PresentationIcon,
  Users,
  User,
  Download,
  Upload,
  Search,
  SlidersHorizontal,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  ArrowUpDown,
  Layers,
  Info,
  FileSpreadsheet
} from 'lucide-react';
import { useData } from '../store/DataContext';
import { Quarter, PresentationRecord, PresentationSheetInfo } from '../types';
import { getClassRoster } from '../utils/calculations';
import { exportPresentationEvaluation } from '../utils/export';

const DEFAULT_MAX_SCORES = {
  ppt: 10,
  duration: 50,
  teamwork: 10,
  answers: 30
};

const normalizeName = (s: unknown): string =>
  String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const normalizeHeader = (s: unknown): string =>
  String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/\s+/g, ' ');

const parseOptionalScore = (raw: unknown): number | undefined => {
  if (raw === undefined || raw === null) return undefined;
  const str = String(raw).trim();
  if (str === '' || str === '-') return undefined;
  const num = Number(str);
  return Number.isFinite(num) ? num : undefined;
};

const Presentation = () => {
  const { state, dispatch } = useData();

  const classes = useMemo(
    () => state.classes.filter(c => !c.isDeleted),
    [state.classes]
  );

  const [selectedClassId, setSelectedClassId] = useState<string>(
    () => state.currentClassId || classes[0]?.id || ''
  );
  const [selectedQuarter, setSelectedQuarter] = useState<Quarter>(
    () => state.currentQuarter || 1
  );

  useEffect(() => {
    if (!classes.some(c => c.id === selectedClassId)) {
      setSelectedClassId(classes[0]?.id || '');
    }
  }, [classes, selectedClassId]);

  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'roster' | 'group' | 'scoreDesc'>('roster');
  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [syncGroupShared, setSyncGroupShared] = useState(true);
  const [importFeedback, setImportFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeClass = useMemo(
    () => classes.find(c => c.id === selectedClassId) || classes[0],
    [classes, selectedClassId]
  );

  const rosterStudents = useMemo(
    () => (activeClass ? getClassRoster(state.students, activeClass.id) : []),
    [state.students, activeClass]
  );

  const sheetInfoId = activeClass ? `${activeClass.id}-${selectedQuarter}` : '';

  const currentInfo: PresentationSheetInfo = useMemo(() => {
    const existing = (state.presentationInfos || []).find(i => i.id === sheetInfoId);
    const defaultYear = `${new Date().getFullYear() - 1}-${new Date().getFullYear()}`;
    return {
      id: sheetInfoId,
      classId: activeClass?.id || '',
      quarter: selectedQuarter,
      title: existing?.title ?? (activeClass ? `Presentation Evaluation for ${activeClass.name} (${defaultYear})` : ''),
      campus: existing?.campus ?? '',
      academicYear: existing?.academicYear ?? defaultYear,
      teacherName: existing?.teacherName ?? '',
      subject: existing?.subject ?? '',
      presentationMode: existing?.presentationMode ?? 'group',
      maxScores: {
        ppt: existing?.maxScores?.ppt ?? DEFAULT_MAX_SCORES.ppt,
        duration: existing?.maxScores?.duration ?? DEFAULT_MAX_SCORES.duration,
        teamwork: existing?.maxScores?.teamwork ?? DEFAULT_MAX_SCORES.teamwork,
        answers: existing?.maxScores?.answers ?? DEFAULT_MAX_SCORES.answers
      }
    };
  }, [state.presentationInfos, sheetInfoId, activeClass, selectedQuarter]);

  const maxScores = currentInfo.maxScores || DEFAULT_MAX_SCORES;
  const totalMaxScore =
    maxScores.ppt + maxScores.duration + maxScores.teamwork + maxScores.answers;
  const presentationMode = currentInfo.presentationMode || 'group';

  const recordMap = useMemo(() => {
    const map = new Map<string, PresentationRecord>();
    if (!activeClass) return map;
    (state.presentationRecords || []).forEach(r => {
      if (r.classId === activeClass.id && r.quarter === selectedQuarter) {
        map.set(r.studentId, r);
      }
    });
    return map;
  }, [state.presentationRecords, activeClass, selectedQuarter]);

  const uniqueGroups = useMemo(() => {
    const set = new Set<string>();
    rosterStudents.forEach(s => {
      const grp = recordMap.get(s.id)?.group?.trim();
      if (grp) set.add(grp);
    });
    return Array.from(set).sort((a, b) => {
      const na = Number(a);
      const nb = Number(b);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      return a.localeCompare(b);
    });
  }, [rosterStudents, recordMap]);

  const getStudentTotal = (rec?: PresentationRecord): number =>
    (rec?.pptPresentation ?? 0) +
    (rec?.duration ?? 0) +
    (rec?.teamwork ?? 0) +
    (rec?.answers ?? 0);

  const isEvaluated = (rec?: PresentationRecord): boolean =>
    rec?.pptPresentation !== undefined ||
    rec?.duration !== undefined ||
    rec?.teamwork !== undefined ||
    rec?.answers !== undefined;

  const stats = useMemo(() => {
    let evaluatedCount = 0;
    let sumTotal = 0;
    let highest = 0;
    rosterStudents.forEach(s => {
      const rec = recordMap.get(s.id);
      const total = getStudentTotal(rec);
      if (isEvaluated(rec)) {
        evaluatedCount += 1;
        sumTotal += total;
        if (total > highest) highest = total;
      }
    });
    return {
      totalStudents: rosterStudents.length,
      evaluatedCount,
      avgScore: evaluatedCount > 0 ? sumTotal / evaluatedCount : 0,
      highestScore: highest,
      groupCount: uniqueGroups.length
    };
  }, [rosterStudents, recordMap, uniqueGroups]);

  const displayedStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = rosterStudents.filter(s => {
      const rec = recordMap.get(s.id);
      const grp = rec?.group?.trim() || '';

      if (q) {
        const matchesName =
          s.name.toLowerCase().includes(q) ||
          (s.khmerName && s.khmerName.toLowerCase().includes(q)) ||
          grp.toLowerCase().includes(q);
        if (!matchesName) return false;
      }

      if (groupFilter === 'UNASSIGNED') {
        if (grp !== '') return false;
      } else if (groupFilter !== 'ALL') {
        if (grp !== groupFilter) return false;
      }

      return true;
    });

    if (sortBy === 'group') {
      return [...filtered].sort((a, b) => {
        const ga = recordMap.get(a.id)?.group?.trim() || '';
        const gb = recordMap.get(b.id)?.group?.trim() || '';
        if (ga === '' && gb !== '') return 1;
        if (ga !== '' && gb === '') return -1;
        if (ga !== gb) {
          const na = Number(ga);
          const nb = Number(gb);
          if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
          return ga.localeCompare(gb);
        }
        return a.displayNum - b.displayNum;
      });
    }

    if (sortBy === 'scoreDesc') {
      return [...filtered].sort((a, b) => {
        const ta = getStudentTotal(recordMap.get(a.id));
        const tb = getStudentTotal(recordMap.get(b.id));
        if (tb !== ta) return tb - ta;
        return a.displayNum - b.displayNum;
      });
    }

    return filtered;
  }, [rosterStudents, recordMap, searchQuery, groupFilter, sortBy]);

  const flashSaved = () => {
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  const updateSheetInfo = (patch: Partial<PresentationSheetInfo>) => {
    if (!activeClass) return;
    dispatch({
      type: 'UPDATE_PRESENTATION_INFO',
      payload: {
        ...currentInfo,
        ...patch,
        id: `${activeClass.id}-${selectedQuarter}`,
        classId: activeClass.id,
        quarter: selectedQuarter
      }
    });
    flashSaved();
  };

  const buildRecord = (
    studentId: string,
    patch: Partial<PresentationRecord>
  ): PresentationRecord => {
    const existing = recordMap.get(studentId);
    return {
      id: existing?.id || `${activeClass?.id}-${selectedQuarter}-${studentId}`,
      studentId,
      classId: activeClass?.id || '',
      quarter: selectedQuarter,
      group: existing?.group,
      pptPresentation: existing?.pptPresentation,
      duration: existing?.duration,
      teamwork: existing?.teamwork,
      answers: existing?.answers,
      questions: existing?.questions,
      ...patch
    };
  };

  const handleFieldChange = (
    studentId: string,
    field: keyof Pick<
      PresentationRecord,
      'group' | 'pptPresentation' | 'duration' | 'teamwork' | 'answers' | 'questions'
    >,
    value: string | number | undefined
  ) => {
    if (!activeClass) return;

    const updatedPrimary = buildRecord(studentId, { [field]: value });
    const grp = updatedPrimary.group?.trim() || '';

    const shouldSyncGroupField =
      presentationMode === 'group' &&
      syncGroupShared &&
      grp !== '' &&
      (field === 'pptPresentation' || field === 'duration' || field === 'questions');

    if (shouldSyncGroupField) {
      const teammates = rosterStudents.filter(s => {
        if (s.id === studentId) return false;
        const r = recordMap.get(s.id);
        return (r?.group?.trim() || '') === grp;
      });

      if (teammates.length > 0) {
        const batch: PresentationRecord[] = [
          updatedPrimary,
          ...teammates.map(t => buildRecord(t.id, { [field]: value }))
        ];
        dispatch({ type: 'BULK_UPDATE_PRESENTATION_RECORDS', payload: batch });
        flashSaved();
        return;
      }
    }

    dispatch({ type: 'UPDATE_PRESENTATION_RECORD', payload: updatedPrimary });
    flashSaved();
  };

  const handleScoreInput = (
    studentId: string,
    field: 'pptPresentation' | 'duration' | 'teamwork' | 'answers',
    raw: string
  ) => {
    if (raw.trim() === '') {
      handleFieldChange(studentId, field, undefined);
      return;
    }
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    handleFieldChange(studentId, field, Math.max(0, num));
  };

  const handleSyncFromStudentToGroup = (studentId: string) => {
    if (!activeClass) return;
    const sourceRec = recordMap.get(studentId);
    const grp = sourceRec?.group?.trim() || '';
    if (!grp) return;

    const batch = rosterStudents
      .filter(s => (recordMap.get(s.id)?.group?.trim() || '') === grp)
      .map(s =>
        buildRecord(s.id, {
          pptPresentation: sourceRec?.pptPresentation,
          duration: sourceRec?.duration,
          questions: sourceRec?.questions
        })
      );

    if (batch.length > 0) {
      dispatch({ type: 'BULK_UPDATE_PRESENTATION_RECORDS', payload: batch });
      flashSaved();
    }
  };

  const handleExport = () => {
    if (!activeClass) return;
    exportPresentationEvaluation({
      students: rosterStudents,
      records: Array.from(recordMap.values()),
      classObj: activeClass,
      quarter: selectedQuarter,
      info: currentInfo
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeClass) return;

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[sheetName];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
        header: 1,
        defval: ''
      });

      if (!matrix || matrix.length === 0) {
        setImportFeedback({ type: 'error', message: 'The uploaded file is empty.' });
        return;
      }

      // Locate header row flexibly across first 10 rows
      let headerRowIndex = -1;
      for (let i = 0; i < Math.min(matrix.length, 10); i++) {
        const row = matrix[i].map(normalizeHeader);
        const hasName = row.some(c => c.includes('student') || c === 'name');
        const hasCriterion = row.some(
          c =>
            c.includes('ptt') ||
            c.includes('ppt') ||
            c.includes('duration') ||
            c.includes('teamwork') ||
            c.includes('answer')
        );
        if (hasName && hasCriterion) {
          headerRowIndex = i;
          break;
        }
      }

      if (headerRowIndex === -1) {
        setImportFeedback({
          type: 'error',
          message:
            'Could not find Presentation column headers (Student\'s name, PPT Presentation / PTT Preparation, Duration, Teamwork, Answers).'
        });
        return;
      }

      const headers = matrix[headerRowIndex].map(normalizeHeader);
      const findCol = (preds: ((h: string) => boolean)[]) =>
        headers.findIndex(h => preds.some(fn => fn(h)));

      const nameCol = findCol([h => h.includes('student'), h => h === 'name']);
      const groupCol = findCol([h => h === 'group' || h.includes('group')]);
      const pptCol = findCol([
        h => h.includes('ppt') || h.includes('ptt') || h.includes('preparation')
      ]);
      const durationCol = findCol([h => h.includes('duration')]);
      const teamworkCol = findCol([h => h.includes('teamwork')]);
      const answersCol = findCol([h => h.includes('answer')]);
      const questionsCol = findCol([h => h.includes('question')]);

      // Extract optional top title row if present above header
      let importedTitle = currentInfo.title || '';
      if (headerRowIndex > 0) {
        const firstNonEmpty = matrix[0].find(c => String(c ?? '').trim() !== '');
        if (firstNonEmpty) {
          importedTitle = String(firstNonEmpty).trim();
        }
      }

      const studentByName = new Map(
        rosterStudents.map(s => [normalizeName(s.name), s])
      );

      const importedRecords: PresentationRecord[] = [];
      const unmatchedNames: string[] = [];
      let campusVal = currentInfo.campus || '';
      let yearVal = currentInfo.academicYear || '';
      let teacherVal = currentInfo.teacherName || '';
      let subjectVal = currentInfo.subject || '';

      const extractMetaValue = (row: unknown[], labelCol: number): string => {
        const cellText = String(row[labelCol] ?? '').trim();
        const colonIdx = cellText.indexOf(':');
        if (colonIdx !== -1 && cellText.slice(colonIdx + 1).trim() !== '') {
          return cellText.slice(colonIdx + 1).trim();
        }
        for (let c = labelCol + 1; c < row.length; c++) {
          const val = String(row[c] ?? '').trim();
          if (val !== '') return val;
        }
        return '';
      };

      for (let r = headerRowIndex + 1; r < matrix.length; r++) {
        const row = matrix[r];
        if (!row) continue;

        // Check if this row is part of the bottom metadata block
        let isMetaRow = false;
        for (let c = 0; c < Math.min(row.length, 4); c++) {
          const low = normalizeHeader(row[c]);
          if (low.startsWith('campus')) {
            const v = extractMetaValue(row, c);
            if (v) campusVal = v;
            isMetaRow = true;
            break;
          }
          if (low.startsWith('academic year') || low.startsWith('accademic year')) {
            const v = extractMetaValue(row, c);
            if (v) yearVal = v;
            isMetaRow = true;
            break;
          }
          if (low.startsWith('teachers name') || low.startsWith('teacher name')) {
            const v = extractMetaValue(row, c);
            if (v) teacherVal = v;
            isMetaRow = true;
            break;
          }
          if (low.startsWith('subject')) {
            const v = extractMetaValue(row, c);
            if (v) subjectVal = v;
            isMetaRow = true;
            break;
          }
        }
        if (isMetaRow) continue;

        const rawStudentName = nameCol >= 0 ? String(row[nameCol] ?? '').trim() : '';
        if (!rawStudentName) continue;

        const student = studentByName.get(normalizeName(rawStudentName));
        if (!student) {
          unmatchedNames.push(rawStudentName);
          continue;
        }

        const groupVal = groupCol >= 0 ? String(row[groupCol] ?? '').trim() : '';
        const pptVal = pptCol >= 0 ? parseOptionalScore(row[pptCol]) : undefined;
        const durVal = durationCol >= 0 ? parseOptionalScore(row[durationCol]) : undefined;
        const tmwVal = teamworkCol >= 0 ? parseOptionalScore(row[teamworkCol]) : undefined;
        const ansVal = answersCol >= 0 ? parseOptionalScore(row[answersCol]) : undefined;
        const qVal = questionsCol >= 0 ? String(row[questionsCol] ?? '').trim() : '';

        importedRecords.push(
          buildRecord(student.id, {
            group: groupVal || undefined,
            pptPresentation: pptVal,
            duration: durVal,
            teamwork: tmwVal,
            answers: ansVal,
            questions: qVal || undefined
          })
        );
      }

      if (importedRecords.length > 0) {
        dispatch({ type: 'BULK_UPDATE_PRESENTATION_RECORDS', payload: importedRecords });
      }

      updateSheetInfo({
        title: importedTitle,
        campus: campusVal,
        academicYear: yearVal,
        teacherName: teacherVal,
        subject: subjectVal
      });

      const unmatchedNote =
        unmatchedNames.length > 0
          ? ` (${unmatchedNames.length} name(s) not in ${activeClass.name} roster: ${unmatchedNames.slice(0, 4).join(', ')}${unmatchedNames.length > 4 ? '...' : ''})`
          : '';

      setImportFeedback({
        type: importedRecords.length > 0 ? 'success' : 'error',
        message:
          importedRecords.length > 0
            ? `Imported presentation scores for ${importedRecords.length} student(s) in ${activeClass.name} (Q${selectedQuarter}).${unmatchedNote}`
            : `No matching student names found in ${activeClass.name}.${unmatchedNote}`
      });
    } catch (err) {
      setImportFeedback({
        type: 'error',
        message: `Failed to read file: ${err instanceof Error ? err.message : 'Invalid spreadsheet format'}`
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  if (!activeClass) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
        <PresentationIcon className="w-12 h-12 text-slate-300 mx-auto mb-3" />
        <h2 className="text-lg font-bold text-slate-800">No Classes Found</h2>
        <p className="text-sm text-slate-500 mt-1">
          Please create a class in Settings first before recording presentation assessments.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
              <PresentationIcon className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900">Presentation Assessment</h1>
              <p className="text-sm text-slate-500">
                Evaluate group or individual presentations across PPT, Duration, Teamwork, Answers &amp; Questions
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {savedNotice && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-semibold border border-emerald-200">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Saved
            </span>
          )}

          <button
            type="button"
            onClick={() => setShowConfigPanel(v => !v)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium border transition-colors ${
              showConfigPanel
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            Rubric &amp; Sheet Info
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xlsm,.xls,.csv"
            onChange={handleImportFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-white text-slate-700 border border-slate-200 rounded-lg text-sm font-medium hover:bg-slate-50 transition-colors"
          >
            <Upload className="w-4 h-4" />
            Import Excel
          </button>

          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700 shadow-sm transition-colors"
          >
            <Download className="w-4 h-4" />
            Export Excel
          </button>
        </div>
      </div>

      {/* Import Feedback Banner */}
      {importFeedback && (
        <div
          className={`flex items-start justify-between gap-3 p-3.5 rounded-xl border text-sm ${
            importFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {importFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
            )}
            <span>{importFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setImportFeedback(null)}
            className="text-xs font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Class, Quarter & Presentation Mode Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Class
            </label>
            <select
              value={activeClass.id}
              onChange={e => {
                setSelectedClassId(e.target.value);
                setGroupFilter('ALL');
              }}
              className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              {classes.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Quarter
            </label>
            <div className="inline-flex bg-slate-100 p-1 rounded-lg">
              {([1, 2, 3, 4] as Quarter[]).map(q => (
                <button
                  key={q}
                  type="button"
                  onClick={() => {
                    setSelectedQuarter(q);
                    setGroupFilter('ALL');
                  }}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                    selectedQuarter === q
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Q{q}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Presentation Mode
            </label>
            <div className="inline-flex bg-slate-100 p-1 rounded-lg">
              <button
                type="button"
                onClick={() => updateSheetInfo({ presentationMode: 'group' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                  presentationMode === 'group'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                Group
              </button>
              <button
                type="button"
                onClick={() => updateSheetInfo({ presentationMode: 'individual' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                  presentationMode === 'individual'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                Individual
              </button>
            </div>
          </div>
        </div>

        {/* Mode Sync Hint */}
        {presentationMode === 'group' && (
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 bg-indigo-50/70 border border-indigo-100 px-3 py-2 rounded-lg cursor-pointer select-none">
            <input
              type="checkbox"
              checked={syncGroupShared}
              onChange={e => setSyncGroupShared(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>Auto-sync PPT, Duration &amp; Questions across same group</span>
          </label>
        )}
      </div>

      {/* Collapsible Rubric & Sheet Metadata Panel */}
      {showConfigPanel && (
        <div className="bg-white rounded-xl border border-indigo-200 p-5 shadow-sm space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900">
                Sheet Metadata &amp; Flexible Rubric Distribution
              </h2>
            </div>
            <button
              type="button"
              onClick={() =>
                updateSheetInfo({ maxScores: { ...DEFAULT_MAX_SCORES } })
              }
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Rubric (10 / 50 / 10 / 30 = 100)
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="lg:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Sheet Title (Row 1 in Excel)
              </label>
              <input
                type="text"
                value={currentInfo.title || ''}
                onChange={e => updateSheetInfo({ title: e.target.value })}
                placeholder="e.g. Presentation Evaluation for 9th Grade (2023-2024)"
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Campus
              </label>
              <input
                type="text"
                value={currentInfo.campus || ''}
                onChange={e => updateSheetInfo({ campus: e.target.value })}
                placeholder="e.g. TTP"
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Academic Year
              </label>
              <input
                type="text"
                value={currentInfo.academicYear || ''}
                onChange={e => updateSheetInfo({ academicYear: e.target.value })}
                placeholder="e.g. 2023-2024"
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Teacher&apos;s Name
              </label>
              <input
                type="text"
                value={currentInfo.teacherName || ''}
                onChange={e => updateSheetInfo({ teacherName: e.target.value })}
                placeholder="Teacher name"
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 pt-1">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Subject
              </label>
              <input
                type="text"
                value={currentInfo.subject || ''}
                onChange={e => updateSheetInfo({ subject: e.target.value })}
                placeholder="e.g. Biology"
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            {(
              [
                ['ppt', 'PPT Presentation Max'],
                ['duration', 'Duration Max'],
                ['teamwork', 'Teamwork Max'],
                ['answers', 'Answers Max']
              ] as const
            ).map(([key, label]) => (
              <div key={key}>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  {label}
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={maxScores[key]}
                  onChange={e => {
                    const val = Math.max(0, Number(e.target.value) || 0);
                    updateSheetInfo({
                      maxScores: {
                        ...maxScores,
                        [key]: val
                      }
                    });
                  }}
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Evaluated Students</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">
            {stats.evaluatedCount}{' '}
            <span className="text-sm font-medium text-slate-400">
              / {stats.totalStudents}
            </span>
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Class Average</p>
          <p className="text-2xl font-bold text-indigo-600 mt-1">
            {stats.avgScore.toFixed(1)}{' '}
            <span className="text-sm font-medium text-slate-400">/ {totalMaxScore}</span>
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Highest Score</p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">
            {stats.highestScore}{' '}
            <span className="text-sm font-medium text-slate-400">/ {totalMaxScore}</span>
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Presentation Groups</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">
            {stats.groupCount}{' '}
            <span className="text-xs font-medium text-slate-400 ml-1">
              ({presentationMode === 'group' ? 'Group Mode' : 'Individual Mode'})
            </span>
          </p>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search student or group..."
            className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
            <Layers className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={groupFilter}
              onChange={e => setGroupFilter(e.target.value)}
              className="text-xs font-medium text-slate-700 bg-transparent focus:outline-none"
            >
              <option value="ALL">All Groups</option>
              {uniqueGroups.map(g => (
                <option key={g} value={g}>
                  Group {g}
                </option>
              ))}
              <option value="UNASSIGNED">Unassigned</option>
            </select>
          </div>

          <div className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={sortBy}
              onChange={e => setSortBy(e.target.value as 'roster' | 'group' | 'scoreDesc')}
              className="text-xs font-medium text-slate-700 bg-transparent focus:outline-none"
            >
              <option value="roster">Order: Class Roster</option>
              <option value="group">Order: Group Number</option>
              <option value="scoreDesc">Order: Highest Score</option>
            </select>
          </div>
        </div>
      </div>

      {/* Assessment Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-sm">
            {currentInfo.title || `Presentation Evaluation - ${activeClass.name}`}
          </span>
          <span className="text-xs text-slate-300">
            Quarter {selectedQuarter} • Total Max: {totalMaxScore} pts
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[1040px]">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-200 text-xs font-semibold text-slate-700">
                <th className="py-3 px-3 text-center w-12">No.</th>
                <th className="py-3 px-3 min-w-[190px]">Student&apos;s Name</th>
                <th className="py-3 px-2.5 text-center w-24">Group</th>
                <th className="py-3 px-2 text-center w-28">
                  <div>PPT Presentation</div>
                  <div className="text-[10px] font-normal text-slate-500">
                    / {maxScores.ppt}
                  </div>
                </th>
                <th className="py-3 px-2 text-center w-32">
                  <div>Presentation Duration</div>
                  <div className="text-[10px] font-normal text-slate-500">
                    / {maxScores.duration}
                  </div>
                </th>
                <th className="py-3 px-2 text-center w-24">
                  <div>Teamwork</div>
                  <div className="text-[10px] font-normal text-slate-500">
                    / {maxScores.teamwork}
                  </div>
                </th>
                <th className="py-3 px-2 text-center w-24">
                  <div>Answers</div>
                  <div className="text-[10px] font-normal text-slate-500">
                    / {maxScores.answers}
                  </div>
                </th>
                <th className="py-3 px-3 text-center w-24 bg-indigo-50/70 text-indigo-900">
                  <div>Scores</div>
                  <div className="text-[10px] font-normal text-indigo-600">
                    / {totalMaxScore}
                  </div>
                </th>
                <th className="py-3 px-3 min-w-[290px]">Questions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {displayedStudents.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500 text-sm">
                    No students match the current filter in {activeClass.name}.
                  </td>
                </tr>
              ) : (
                displayedStudents.map((student, idx) => {
                  const rec = recordMap.get(student.id);
                  const total = getStudentTotal(rec);
                  const rowBg = idx % 2 === 1 ? 'bg-slate-50/80' : 'bg-white';
                  const overMax = {
                    ppt: (rec?.pptPresentation ?? 0) > maxScores.ppt,
                    duration: (rec?.duration ?? 0) > maxScores.duration,
                    teamwork: (rec?.teamwork ?? 0) > maxScores.teamwork,
                    answers: (rec?.answers ?? 0) > maxScores.answers
                  };

                  return (
                    <tr key={student.id} className={`${rowBg} hover:bg-indigo-50/30 align-top transition-colors`}>
                      <td className="py-2.5 px-3 text-center font-medium text-slate-500 pt-3.5">
                        {student.displayNum}
                      </td>
                      <td className="py-2.5 px-3 pt-3">
                        <div className="font-medium text-slate-900">{student.name}</div>
                        {student.khmerName && (
                          <div className="text-xs text-slate-500">{student.khmerName}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 pt-2.5 text-center">
                        <div className="flex flex-col items-center gap-1">
                          <input
                            type="text"
                            value={rec?.group ?? ''}
                            onChange={e =>
                              handleFieldChange(
                                student.id,
                                'group',
                                e.target.value
                              )
                            }
                            placeholder={presentationMode === 'group' ? '#' : 'Ind'}
                            className="w-16 px-2 py-1.5 text-center text-sm border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                          {presentationMode === 'group' && rec?.group?.trim() && (
                            <button
                              type="button"
                              title="Copy this student's PPT, Duration & Questions to all teammates in this group"
                              onClick={() => handleSyncFromStudentToGroup(student.id)}
                              className="text-[10px] font-medium text-indigo-600 hover:underline"
                            >
                              Sync Grp {rec.group.trim()}
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-2 pt-2.5 text-center">
                        <input
                          type="number"
                          min={0}
                          max={maxScores.ppt}
                          step="any"
                          inputMode="decimal"
                          value={rec?.pptPresentation ?? ''}
                          onChange={e =>
                            handleScoreInput(student.id, 'pptPresentation', e.target.value)
                          }
                          placeholder="-"
                          className={`w-20 px-2 py-1.5 text-center text-sm border rounded-md bg-white focus:outline-none focus:ring-2 ${
                            overMax.ppt
                              ? 'border-amber-400 focus:ring-amber-500 text-amber-700'
                              : 'border-slate-200 focus:ring-indigo-500'
                          }`}
                        />
                      </td>

                      <td className="py-2.5 px-2 pt-2.5 text-center">
                        <input
                          type="number"
                          min={0}
                          max={maxScores.duration}
                          step="any"
                          inputMode="decimal"
                          value={rec?.duration ?? ''}
                          onChange={e =>
                            handleScoreInput(student.id, 'duration', e.target.value)
                          }
                          placeholder="-"
                          className={`w-20 px-2 py-1.5 text-center text-sm border rounded-md bg-white focus:outline-none focus:ring-2 ${
                            overMax.duration
                              ? 'border-amber-400 focus:ring-amber-500 text-amber-700'
                              : 'border-slate-200 focus:ring-indigo-500'
                          }`}
                        />
                      </td>

                      <td className="py-2.5 px-2 pt-2.5 text-center">
                        <input
                          type="number"
                          min={0}
                          max={maxScores.teamwork}
                          step="any"
                          inputMode="decimal"
                          value={rec?.teamwork ?? ''}
                          onChange={e =>
                            handleScoreInput(student.id, 'teamwork', e.target.value)
                          }
                          placeholder="-"
                          className={`w-20 px-2 py-1.5 text-center text-sm border rounded-md bg-white focus:outline-none focus:ring-2 ${
                            overMax.teamwork
                              ? 'border-amber-400 focus:ring-amber-500 text-amber-700'
                              : 'border-slate-200 focus:ring-indigo-500'
                          }`}
                        />
                      </td>

                      <td className="py-2.5 px-2 pt-2.5 text-center">
                        <input
                          type="number"
                          min={0}
                          max={maxScores.answers}
                          step="any"
                          inputMode="decimal"
                          value={rec?.answers ?? ''}
                          onChange={e =>
                            handleScoreInput(student.id, 'answers', e.target.value)
                          }
                          placeholder="-"
                          className={`w-20 px-2 py-1.5 text-center text-sm border rounded-md bg-white focus:outline-none focus:ring-2 ${
                            overMax.answers
                              ? 'border-amber-400 focus:ring-amber-500 text-amber-700'
                              : 'border-slate-200 focus:ring-indigo-500'
                          }`}
                        />
                      </td>

                      <td className="py-2.5 px-3 pt-3.5 text-center bg-indigo-50/40">
                        <span
                          className={`inline-block min-w-[3rem] px-2.5 py-1 rounded-md font-bold text-sm ${
                            isEvaluated(rec)
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {Number.isInteger(total) ? total : total.toFixed(1)}
                        </span>
                      </td>

                      <td className="py-2 px-3">
                        <textarea
                          rows={2}
                          value={rec?.questions ?? ''}
                          onChange={e =>
                            handleFieldChange(student.id, 'questions', e.target.value)
                          }
                          placeholder="Enter Q&A questions..."
                          className="w-full px-2.5 py-1.5 text-xs leading-relaxed border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y min-h-[52px]"
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer Info Strip matching Excel metadata */}
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <span>
              <strong className="text-slate-800">Campus:</strong>{' '}
              {currentInfo.campus || '—'}
            </span>
            <span>
              <strong className="text-slate-800">Academic Year:</strong>{' '}
              {currentInfo.academicYear || '—'}
            </span>
            <span>
              <strong className="text-slate-800">Teacher&apos;s name:</strong>{' '}
              {currentInfo.teacherName || '—'}
            </span>
            <span>
              <strong className="text-slate-800">Subject:</strong>{' '}
              {currentInfo.subject || '—'}
            </span>
          </div>
          <div className="inline-flex items-center gap-1.5 text-slate-500">
            <Info className="w-3.5 h-3.5" />
            <span>Scores calculate automatically and save instantly.</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Presentation;
