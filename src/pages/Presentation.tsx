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
  CheckCircle2,
  AlertCircle,
  ArrowUpDown,
  Layers,
  Save,
  Pencil,
  Eye,
  Plus,
  X,
  ClipboardCheck,
  Award,
  Info,
  BookOpen
} from 'lucide-react';
import { useData } from '../store/DataContext';
import {
  Quarter,
  PresentationRecord,
  PresentationSheetInfo,
  PresentationSubScores
} from '../types';
import { getClassRoster } from '../utils/calculations';
import { exportPresentationEvaluation } from '../utils/export';
import { exportPresentationAssessmentPdf } from '../utils/pdfExport';
import {
  PRESENTATION_RUBRIC,
  PRESENTATION_GRADE_SCALE,
  CRITERION_MAX_MAP,
  GROUP_MAX_SCORE,
  INDIVIDUAL_MAX_SCORE,
  TOTAL_MAX_SCORE,
  CriterionDef,
  clampScore,
  sumCriterionSubScores,
  getPresentationScores,
  hasAnyPresentationScore,
  getPresentationGrade,
  formatScoreNumber
} from '../utils/presentationRubric';

type CriterionField = CriterionDef['id'];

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
    .replace(/\s*\(\s*\/\s*\d+\s*\)/g, '')
    .replace(/\s+/g, ' ');

const parseOptionalScore = (raw: unknown): number | undefined => {
  if (raw === undefined || raw === null) return undefined;
  const str = String(raw).trim();
  if (str === '' || str === '-') return undefined;
  const num = Number(str);
  return Number.isFinite(num) ? num : undefined;
};

const formatGroupLabel = (grp: string): string => {
  const trimmed = grp.trim();
  if (!trimmed) return '';
  return /^group\b/i.test(trimmed) ? trimmed : `Group ${trimmed}`;
};

const Presentation = () => {
  const { state, dispatch } = useData();

  const classes = useMemo(
    () =>
      state.classes.filter(
        c => !state.currentYearId || c.academicYearId === state.currentYearId
      ),
    [state.classes, state.currentYearId]
  );

  const selectedClassId =
    state.currentClassId && classes.some(c => c.id === state.currentClassId)
      ? state.currentClassId
      : classes[0]?.id || '';

  const selectedQuarter: Quarter = state.currentQuarter || 1;

  useEffect(() => {
    if (classes.length > 0 && !classes.some(c => c.id === state.currentClassId)) {
      dispatch({ type: 'SET_CURRENT_CLASS', payload: classes[0].id });
    }
  }, [classes, state.currentClassId, dispatch]);

  // View & UI Controls
  const [isEditing, setIsEditing] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'roster' | 'group' | 'scoreDesc'>('roster');
  const [showRubricPanel, setShowRubricPanel] = useState(false);
  const [showGroupManager, setShowGroupManager] = useState(false);
  const [syncGroupScores, setSyncGroupScores] = useState(true);
  const [activeRubricStudentId, setActiveRubricStudentId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState('');
  const [selectedStudentIdsForGroup, setSelectedStudentIdsForGroup] = useState<string[]>([]);
  const [targetAssignGroup, setTargetAssignGroup] = useState('');
  const [limitWarning, setLimitWarning] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Staged draft records & sheet info for explicit Save / Edit workflow
  const [draftRecords, setDraftRecords] = useState<Record<string, PresentationRecord>>({});
  const [draftInfo, setDraftInfo] = useState<PresentationSheetInfo | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadedSheetKeyRef = useRef<string>('');

  const activeClass = useMemo(
    () => classes.find(c => c.id === selectedClassId) || classes[0],
    [classes, selectedClassId]
  );

  const rosterStudents = useMemo(
    () => (activeClass ? getClassRoster(state.students, activeClass.id) : []),
    [state.students, activeClass]
  );

  const sheetInfoId = activeClass ? `${activeClass.id}-${selectedQuarter}` : '';

  const storedInfo: PresentationSheetInfo = useMemo(() => {
    const existing = (state.presentationInfos || []).find(i => i.id === sheetInfoId);
    const defaultYear = `${new Date().getFullYear() - 1}-${new Date().getFullYear()}`;
    return {
      id: sheetInfoId,
      classId: activeClass?.id || '',
      quarter: selectedQuarter,
      title:
        existing?.title ??
        (activeClass ? `Presentation Assessment - ${activeClass.name} (${defaultYear})` : ''),
      campus: existing?.campus ?? '',
      academicYear: existing?.academicYear ?? defaultYear,
      teacherName: existing?.teacherName ?? '',
      subject: existing?.subject ?? '',
      presentationMode: existing?.presentationMode ?? 'group',
      groups: existing?.groups ?? []
    };
  }, [state.presentationInfos, sheetInfoId, activeClass, selectedQuarter]);

  const storedRecordsMap = useMemo(() => {
    const map: Record<string, PresentationRecord> = {};
    if (!activeClass) return map;
    (state.presentationRecords || []).forEach(r => {
      if (r.classId === activeClass.id && r.quarter === selectedQuarter) {
        map[r.studentId] = r;
      }
    });
    return map;
  }, [state.presentationRecords, activeClass, selectedQuarter]);

  // Sync draft state only on sheet change or clean remote load (preserve active user edits/selections)
  useEffect(() => {
    if (loadedSheetKeyRef.current !== sheetInfoId) {
      loadedSheetKeyRef.current = sheetInfoId;
      setDraftRecords(storedRecordsMap);
      setDraftInfo(storedInfo);
      setHasUnsavedChanges(false);
      setActiveRubricStudentId(null);
      setSelectedStudentIdsForGroup([]);
    } else if (!hasUnsavedChanges) {
      setDraftRecords(storedRecordsMap);
      setDraftInfo(storedInfo);
    }
  }, [sheetInfoId, storedRecordsMap, storedInfo, hasUnsavedChanges]);

  const activeInfo = draftInfo || storedInfo;
  const presentationMode = activeInfo.presentationMode || 'group';

  const getRecord = (studentId: string): PresentationRecord | undefined =>
    draftRecords[studentId];

  const buildRecord = (
    studentId: string,
    patch: Partial<PresentationRecord>
  ): PresentationRecord => {
    const existing = draftRecords[studentId];
    return {
      id: existing?.id || `${activeClass?.id}-${selectedQuarter}-${studentId}`,
      studentId,
      classId: activeClass?.id || '',
      quarter: selectedQuarter,
      group: existing?.group,
      pptPresentation: existing?.pptPresentation,
      duration: existing?.duration,
      teamwork: existing?.teamwork,
      presentationSkills: existing?.presentationSkills,
      answers: existing?.answers,
      audienceQuestions: existing?.audienceQuestions,
      subScores: existing?.subScores ? { ...existing.subScores } : undefined,
      questions: existing?.questions,
      ...patch
    };
  };

  const allGroups = useMemo(() => {
    const set = new Set<string>(activeInfo.groups || []);
    rosterStudents.forEach(s => {
      const grp = draftRecords[s.id]?.group?.trim();
      if (grp) set.add(grp);
    });
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [activeInfo.groups, rosterStudents, draftRecords]);

  useEffect(() => {
    if (allGroups.length > 0 && !targetAssignGroup) {
      setTargetAssignGroup(allGroups[0]);
    }
  }, [allGroups, targetAssignGroup]);

  const stats = useMemo(() => {
    let evaluatedCount = 0;
    let totalSum = 0;
    let groupSum = 0;
    let indSum = 0;
    let highest = 0;
    const gradeCounts: Record<string, number> = {
      A: 0,
      B: 0,
      C: 0,
      D: 0,
      E: 0,
      F: 0
    };

    rosterStudents.forEach(s => {
      const rec = draftRecords[s.id];
      if (hasAnyPresentationScore(rec)) {
        const calc = getPresentationScores(rec);
        evaluatedCount += 1;
        totalSum += calc.totalScore;
        groupSum += calc.groupScore;
        indSum += calc.individualScore;
        if (calc.totalScore > highest) highest = calc.totalScore;
        const g = getPresentationGrade(calc.totalScore).grade;
        gradeCounts[g] = (gradeCounts[g] || 0) + 1;
      }
    });

    return {
      totalStudents: rosterStudents.length,
      evaluatedCount,
      avgTotal: evaluatedCount > 0 ? totalSum / evaluatedCount : 0,
      avgGroup: evaluatedCount > 0 ? groupSum / evaluatedCount : 0,
      avgIndividual: evaluatedCount > 0 ? indSum / evaluatedCount : 0,
      highestScore: highest,
      gradeCounts
    };
  }, [rosterStudents, draftRecords]);

  const displayedStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = rosterStudents.filter(s => {
      const rec = draftRecords[s.id];
      const grp = rec?.group?.trim() || '';

      if (q) {
        const matchesName =
          s.name.toLowerCase().includes(q) ||
          (s.nameKhmer && s.nameKhmer.toLowerCase().includes(q)) ||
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
        const ga = draftRecords[a.id]?.group?.trim() || '';
        const gb = draftRecords[b.id]?.group?.trim() || '';
        if (ga === '' && gb !== '') return 1;
        if (ga !== '' && gb === '') return -1;
        if (ga !== gb) {
          return ga.localeCompare(gb, undefined, { numeric: true, sensitivity: 'base' });
        }
        return a.displayNum - b.displayNum;
      });
    }

    if (sortBy === 'scoreDesc') {
      return [...filtered].sort((a, b) => {
        const ta = getPresentationScores(draftRecords[a.id]).totalScore;
        const tb = getPresentationScores(draftRecords[b.id]).totalScore;
        if (tb !== ta) return tb - ta;
        return a.displayNum - b.displayNum;
      });
    }

    return filtered;
  }, [rosterStudents, draftRecords, searchQuery, groupFilter, sortBy]);

  const showLimitAlert = (msg: string) => {
    setLimitWarning(msg);
    window.setTimeout(() => setLimitWarning(null), 2600);
  };

  const commitAllDrafts = (
    recordsToSave: Record<string, PresentationRecord> = draftRecords,
    infoToSave: PresentationSheetInfo = activeInfo
  ) => {
    if (!activeClass) return;
    const list = Object.values(recordsToSave);
    if (list.length > 0) {
      dispatch({ type: 'BULK_UPDATE_PRESENTATION_RECORDS', payload: list });
    }
    dispatch({
      type: 'UPDATE_PRESENTATION_INFO',
      payload: {
        ...infoToSave,
        id: `${activeClass.id}-${selectedQuarter}`,
        classId: activeClass.id,
        quarter: selectedQuarter
      }
    });
    setHasUnsavedChanges(false);
    setLastSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    setStatusBanner({
      type: 'success',
      message: `Saved presentation assessments for ${activeClass.name} (Quarter ${selectedQuarter}).`
    });
    window.setTimeout(() => setStatusBanner(null), 3000);
  };

  const stampAutoSaved = () => {
    setHasUnsavedChanges(false);
    setLastSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  };

  const updateDraftInfo = (patch: Partial<PresentationSheetInfo>) => {
    if (!activeClass) return;
    const nextInfo: PresentationSheetInfo = {
      ...(draftInfo || storedInfo),
      ...patch,
      id: `${activeClass.id}-${selectedQuarter}`,
      classId: activeClass.id,
      quarter: selectedQuarter
    };
    setDraftInfo(nextInfo);
    dispatch({ type: 'UPDATE_PRESENTATION_INFO', payload: nextInfo });
    stampAutoSaved();
  };

  const handleCriterionScoreChange = (
    studentId: string,
    field: CriterionField,
    raw: string
  ) => {
    const max = CRITERION_MAX_MAP[field];
    const criterionDef = PRESENTATION_RUBRIC.find(c => c.id === field);
    let nextVal: number | undefined;

    if (raw.trim() !== '') {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      if (parsed < 0) {
        nextVal = 0;
      } else if (parsed > max) {
        nextVal = max;
        showLimitAlert(`${criterionDef?.label || field} cannot exceed ${max} points.`);
      } else {
        nextVal = Math.round(parsed * 100) / 100;
      }
    }

    const next = { ...draftRecords };
    const current = next[studentId];
    // Clear criterion's sub-scores if user directly overrides criterion cell
    const nextSubScores = current?.subScores ? { ...current.subScores } : undefined;
    if (nextSubScores && criterionDef) {
      criterionDef.subCriteria.forEach(sc => {
        delete nextSubScores[sc.key];
      });
    }

    const updatedPrimary: PresentationRecord = {
      ...buildRecord(studentId, {}),
      ...current,
      [field]: nextVal,
      subScores: nextSubScores
    };
    next[studentId] = updatedPrimary;

    const changedRecords: PresentationRecord[] = [updatedPrimary];
    const grp = updatedPrimary.group?.trim() || '';
    const isGroupCriterion = field === 'pptPresentation' || field === 'teamwork';
    if (presentationMode === 'group' && syncGroupScores && grp && isGroupCriterion) {
      rosterStudents.forEach(s => {
        if (s.id === studentId) return;
        const mate = next[s.id];
        if ((mate?.group?.trim() || '') === grp) {
          const mateSub = mate?.subScores ? { ...mate.subScores } : undefined;
          if (mateSub && criterionDef) {
            criterionDef.subCriteria.forEach(sc => {
              delete mateSub[sc.key];
            });
          }
          const updatedMate: PresentationRecord = {
            ...buildRecord(s.id, {}),
            ...mate,
            [field]: nextVal,
            subScores: mateSub
          };
          next[s.id] = updatedMate;
          changedRecords.push(updatedMate);
        }
      });
    }

    setDraftRecords(next);
    dispatch({ type: 'BULK_UPDATE_PRESENTATION_RECORDS', payload: changedRecords });
    stampAutoSaved();
  };

  const handleGroupOrQuestionsChange = (
    studentId: string,
    field: 'group' | 'questions',
    value: string
  ) => {
    const current = draftRecords[studentId];
    const updatedRecord: PresentationRecord = {
      ...buildRecord(studentId, {}),
      ...current,
      [field]: value || undefined
    };
    setDraftRecords(prev => ({
      ...prev,
      [studentId]: updatedRecord
    }));
    dispatch({ type: 'UPDATE_PRESENTATION_RECORD', payload: updatedRecord });
    stampAutoSaved();
  };

  const handleApplyGroupScores = (
    groupName: string,
    patch: {
      pptPresentation?: number;
      teamwork?: number;
      clearPpt?: boolean;
      clearTeamwork?: boolean;
      subScoresPatch?: Partial<PresentationSubScores>;
    }
  ) => {
    const members = rosterStudents.filter(
      s => (draftRecords[s.id]?.group?.trim() || '') === groupName
    );
    if (members.length === 0) return;

    const next = { ...draftRecords };
    const changedRecords: PresentationRecord[] = [];
    members.forEach(m => {
      const cur = next[m.id];
      const mergedSub: PresentationSubScores = {
        ...(cur?.subScores || {}),
        ...(patch.subScoresPatch || {})
      };
      const updatedMember: PresentationRecord = {
        ...buildRecord(m.id, {}),
        ...cur,
        ...(patch.clearPpt
          ? { pptPresentation: undefined }
          : patch.pptPresentation !== undefined
            ? { pptPresentation: clampScore(patch.pptPresentation, CRITERION_MAX_MAP.pptPresentation) }
            : {}),
        ...(patch.clearTeamwork
          ? { teamwork: undefined }
          : patch.teamwork !== undefined
            ? { teamwork: clampScore(patch.teamwork, CRITERION_MAX_MAP.teamwork) }
            : {}),
        subScores: mergedSub
      };
      next[m.id] = updatedMember;
      changedRecords.push(updatedMember);
    });

    setDraftRecords(next);
    dispatch({ type: 'BULK_UPDATE_PRESENTATION_RECORDS', payload: changedRecords });
    stampAutoSaved();
  };

  const handleCreateGroup = () => {
    const trimmed = newGroupName.trim();
    if (!trimmed) return;
    const existing = activeInfo.groups || [];
    if (!existing.includes(trimmed)) {
      updateDraftInfo({ groups: [...existing, trimmed] });
    }
    setTargetAssignGroup(trimmed);
    setNewGroupName('');
  };

  const handleRemoveGroup = (grp: string) => {
    const nextRecords: Record<string, PresentationRecord> = { ...draftRecords };
    let recordsChanged = false;
    rosterStudents.forEach(s => {
      const cur = nextRecords[s.id];
      if ((cur?.group?.trim() || '') === grp) {
        nextRecords[s.id] = {
          ...cur,
          group: undefined
        };
        recordsChanged = true;
      }
    });

    const nextGroups = (activeInfo.groups || []).filter(g => g !== grp);
    const nextInfo: PresentationSheetInfo = {
      ...activeInfo,
      groups: nextGroups
    };

    if (recordsChanged) {
      setDraftRecords(nextRecords);
    }
    setDraftInfo(nextInfo);
    if (targetAssignGroup === grp) {
      setTargetAssignGroup(nextGroups[0] || '');
    }
    commitAllDrafts(nextRecords, nextInfo);
  };

  const handleAssignSelectedToGroup = (closeAfter = false) => {
    const grp = (targetAssignGroup || newGroupName).trim();
    if (!grp || selectedStudentIdsForGroup.length === 0) return;

    // Copy any existing shared group scores from the first existing member of that group
    const existingMember = rosterStudents.find(
      s =>
        !selectedStudentIdsForGroup.includes(s.id) &&
        (draftRecords[s.id]?.group?.trim() || '') === grp
    );
    const existingGroupRec = existingMember ? draftRecords[existingMember.id] : undefined;

    const nextRecords: Record<string, PresentationRecord> = { ...draftRecords };
    selectedStudentIdsForGroup.forEach(sid => {
      const cur = nextRecords[sid];
      nextRecords[sid] = {
        ...buildRecord(sid, {}),
        ...cur,
        group: grp,
        ...(presentationMode === 'group' && existingGroupRec
          ? {
              pptPresentation: cur?.pptPresentation ?? existingGroupRec.pptPresentation,
              teamwork: cur?.teamwork ?? existingGroupRec.teamwork
            }
          : {})
      };
    });

    const existingGroups = activeInfo.groups || [];
    const nextGroups = existingGroups.includes(grp) ? existingGroups : [...existingGroups, grp];
    const nextInfo: PresentationSheetInfo = {
      ...activeInfo,
      groups: nextGroups
    };

    setDraftRecords(nextRecords);
    setDraftInfo(nextInfo);
    setTargetAssignGroup(grp);
    if (newGroupName.trim() === grp) setNewGroupName('');
    setSelectedStudentIdsForGroup([]);
    commitAllDrafts(nextRecords, nextInfo);

    if (closeAfter) {
      setShowGroupManager(false);
    }
  };

  const handleDoneGroupManager = () => {
    const grp = (targetAssignGroup || newGroupName).trim();
    if (selectedStudentIdsForGroup.length > 0 && grp) {
      handleAssignSelectedToGroup(true);
      return;
    }

    if (newGroupName.trim()) {
      const trimmed = newGroupName.trim();
      const existingGroups = activeInfo.groups || [];
      const nextInfo: PresentationSheetInfo = {
        ...activeInfo,
        groups: existingGroups.includes(trimmed) ? existingGroups : [...existingGroups, trimmed]
      };
      setDraftInfo(nextInfo);
      setNewGroupName('');
      commitAllDrafts(draftRecords, nextInfo);
      setShowGroupManager(false);
      return;
    }

    if (hasUnsavedChanges) {
      commitAllDrafts(draftRecords, activeInfo);
    }
    setShowGroupManager(false);
  };

  const handleExport = () => {
    if (!activeClass) return;
    exportPresentationEvaluation({
      students: rosterStudents,
      records: Object.values(draftRecords),
      classObj: activeClass,
      quarter: selectedQuarter,
      info: activeInfo
    });
  };

  const handleExportPdf = async () => {
    if (!activeClass || isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      await exportPresentationAssessmentPdf({
        students: rosterStudents,
        records: Object.values(draftRecords),
        classObj: activeClass,
        quarter: selectedQuarter,
        info: activeInfo
      });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        message: `Failed to export PDF: ${err instanceof Error ? err.message : 'Unknown error'}`
      });
    } finally {
      setIsExportingPdf(false);
    }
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
        setStatusBanner({ type: 'error', message: 'The uploaded Excel file is empty.' });
        return;
      }

      // Locate header row across top 10 rows
      let headerRowIndex = -1;
      for (let i = 0; i < Math.min(matrix.length, 10); i++) {
        const row = matrix[i].map(normalizeHeader);
        const hasName = row.some(c => c.includes('student') || c === 'name');
        const hasCriterion = row.some(
          c =>
            c.includes('ppt') ||
            c.includes('ptt') ||
            c.includes('teamwork') ||
            c.includes('duration') ||
            c.includes('skills') ||
            c.includes('answer')
        );
        if (hasName && hasCriterion) {
          headerRowIndex = i;
          break;
        }
      }

      if (headerRowIndex === -1) {
        setStatusBanner({
          type: 'error',
          message:
            'Could not find Presentation Assessment column headers (Student Name, PPT Presentation, Teamwork, Duration, etc.).'
        });
        return;
      }

      const headers = matrix[headerRowIndex].map(normalizeHeader);
      const findCol = (preds: ((h: string) => boolean)[]) =>
        headers.findIndex(h => preds.some(fn => fn(h)));

      const nameCol = findCol([h => h.includes('student'), h => h === 'name']);
      const groupCol = findCol([h => h === 'group']);
      const pptCol = findCol([h => h.includes('ppt') || h.includes('ptt')]);
      const teamworkCol = findCol([h => h.includes('teamwork')]);
      const durationCol = findCol([h => h.includes('duration')]);
      const skillsCol = findCol([h => h.includes('skills')]);
      const answersCol = findCol([
        h => h.includes('questions & answers') || h.includes('q&a') || h === 'answers'
      ]);
      const audienceCol = findCol([h => h.includes('audience')]);
      const questionsCol = findCol([
        h => h === 'questions' || h.includes('questions / notes') || h.includes('notes')
      ]);

      const studentByName = new Map(rosterStudents.map(s => [normalizeName(s.name), s]));
      const nextRecords: Record<string, PresentationRecord> = { ...draftRecords };
      const importedList: PresentationRecord[] = [];
      const unmatchedNames: string[] = [];
      const discoveredGroups = new Set<string>(activeInfo.groups || []);

      for (let r = headerRowIndex + 1; r < matrix.length; r++) {
        const row = matrix[r];
        if (!row) continue;

        const firstFew = row.slice(0, 3).map(normalizeHeader);
        if (
          firstFew.some(
            c =>
              c.startsWith('campus') ||
              c.startsWith('academic year') ||
              c.startsWith('accademic year') ||
              c.startsWith('teacher') ||
              c.startsWith('subject')
          )
        ) {
          continue;
        }

        const rawStudentName = nameCol >= 0 ? String(row[nameCol] ?? '').trim() : '';
        if (!rawStudentName) continue;

        const student = studentByName.get(normalizeName(rawStudentName));
        if (!student) {
          unmatchedNames.push(rawStudentName);
          continue;
        }

        const groupVal = groupCol >= 0 ? String(row[groupCol] ?? '').trim() : '';
        if (groupVal) discoveredGroups.add(groupVal);

        const rec = buildRecord(student.id, {
          group: groupVal || undefined,
          pptPresentation:
            pptCol >= 0
              ? clampScore(parseOptionalScore(row[pptCol]), CRITERION_MAX_MAP.pptPresentation)
              : undefined,
          teamwork:
            teamworkCol >= 0
              ? clampScore(parseOptionalScore(row[teamworkCol]), CRITERION_MAX_MAP.teamwork)
              : undefined,
          duration:
            durationCol >= 0
              ? clampScore(parseOptionalScore(row[durationCol]), CRITERION_MAX_MAP.duration)
              : undefined,
          presentationSkills:
            skillsCol >= 0
              ? clampScore(parseOptionalScore(row[skillsCol]), CRITERION_MAX_MAP.presentationSkills)
              : undefined,
          answers:
            answersCol >= 0
              ? clampScore(parseOptionalScore(row[answersCol]), CRITERION_MAX_MAP.answers)
              : undefined,
          audienceQuestions:
            audienceCol >= 0
              ? clampScore(parseOptionalScore(row[audienceCol]), CRITERION_MAX_MAP.audienceQuestions)
              : undefined,
          questions: questionsCol >= 0 ? String(row[questionsCol] ?? '').trim() || undefined : undefined
        });

        nextRecords[student.id] = rec;
        importedList.push(rec);
      }

      if (importedList.length > 0) {
        const updatedInfo = {
          ...activeInfo,
          groups: Array.from(discoveredGroups)
        };
        setDraftRecords(nextRecords);
        setDraftInfo(updatedInfo);
        commitAllDrafts(nextRecords, updatedInfo);
      } else {
        setStatusBanner({
          type: 'error',
          message: `No matching student names found in ${activeClass.name}.`
        });
      }

      if (unmatchedNames.length > 0 && importedList.length > 0) {
        setStatusBanner({
          type: 'success',
          message: `Imported ${importedList.length} student(s). Unmatched names skipped: ${unmatchedNames.slice(0, 4).join(', ')}${unmatchedNames.length > 4 ? '...' : ''}`
        });
      }
    } catch (err) {
      setStatusBanner({
        type: 'error',
        message: `Failed to import Excel file: ${err instanceof Error ? err.message : 'Invalid file'}`
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const activeRubricStudent = useMemo(
    () => rosterStudents.find(s => s.id === activeRubricStudentId) || null,
    [rosterStudents, activeRubricStudentId]
  );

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
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl shrink-0">
            <PresentationIcon className="w-6 h-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-slate-900">Presentation Assessment</h1>
              {lastSavedAt && !hasUnsavedChanges ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Auto-saved {lastSavedAt}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Auto-save enabled
                </span>
              )}
            </div>
            <p className="text-sm text-slate-500 mt-0.5">
              100-Point Evaluation: Group Score (PPT 25 + Teamwork 15 = 40) + Individual Score (Duration 10 + Skills 20 + Q&amp;A 20 + Audience Q 10 = 60)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowGroupManager(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white text-slate-700 border border-slate-200 rounded-lg text-sm font-medium hover:bg-slate-50 transition-colors"
          >
            <Users className="w-4 h-4 text-blue-600" />
            Manage Groups
          </button>

          <button
            type="button"
            onClick={() => setShowRubricPanel(v => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
              showRubricPanel
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <BookOpen className="w-4 h-4" />
            Rubric &amp; Scale
          </button>

          <button
            type="button"
            onClick={() => setIsEditing(v => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
              isEditing
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {isEditing ? (
              <>
                <Eye className="w-4 h-4" />
                Review Mode
              </>
            ) : (
              <>
                <Pencil className="w-4 h-4" />
                Edit Scores
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => commitAllDrafts()}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold shadow-sm transition-colors ${
              hasUnsavedChanges
                ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                : 'bg-slate-800 text-white hover:bg-slate-900'
            }`}
          >
            <Save className="w-4 h-4" />
            Save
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
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white text-slate-700 border border-slate-200 rounded-lg text-sm font-medium hover:bg-slate-50 transition-colors"
          >
            <Upload className="w-4 h-4" />
            Import Excel
          </button>

          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700 shadow-sm transition-colors"
          >
            <Download className="w-4 h-4" />
            Export Excel
          </button>

          <button
            type="button"
            onClick={handleExportPdf}
            disabled={isExportingPdf}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-600 text-white rounded-lg text-sm font-semibold hover:bg-rose-700 disabled:opacity-60 shadow-sm transition-colors"
            title={`Download Quarter ${selectedQuarter} Presentation Assessment as PDF`}
          >
            <Download className="w-4 h-4" />
            {isExportingPdf ? 'Generating PDF...' : 'Export PDF'}
          </button>
        </div>
      </div>

      {/* Feedback / Bounds Alert Banners */}
      {limitWarning && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm font-medium">
          <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
          <span>{limitWarning}</span>
        </div>
      )}

      {statusBanner && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {statusBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            )}
            <span>{statusBanner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-xs font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Class, Quarter & Assessment Mode Controls */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Class
            </label>
            <select
              value={activeClass.id}
              onChange={e => {
                dispatch({ type: 'SET_CURRENT_CLASS', payload: e.target.value || null });
                setGroupFilter('ALL');
              }}
              className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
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
                    dispatch({ type: 'SET_CURRENT_QUARTER', payload: q });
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
              Assessment Mode
            </label>
            <div className="inline-flex bg-slate-100 p-1 rounded-lg">
              <button
                type="button"
                onClick={() => updateDraftInfo({ presentationMode: 'group' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                  presentationMode === 'group'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                Group + Individual
              </button>
              <button
                type="button"
                onClick={() => updateDraftInfo({ presentationMode: 'individual' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                  presentationMode === 'individual'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                Individual Only
              </button>
            </div>
          </div>
        </div>

        {presentationMode === 'group' && (
          <label className="inline-flex items-center gap-2 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 px-3 py-2 rounded-lg cursor-pointer select-none">
            <input
              type="checkbox"
              checked={syncGroupScores}
              onChange={e => setSyncGroupScores(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span>Sync shared Group scores (PPT &amp; Teamwork) across group members</span>
          </label>
        )}
      </div>

      {/* Collapsible Rubric Breakdown, Grading Scale & Sheet Info */}
      {showRubricPanel && (
        <div className="bg-white rounded-xl border border-indigo-200 p-5 shadow-sm space-y-5">
          {/* Sheet Metadata */}
          <div>
            <div className="flex items-center gap-2 mb-3">
              <SlidersHorizontal className="w-4 h-4 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900">Sheet Metadata (Included in Excel Export)</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-600 mb-1">Title</label>
                <input
                  type="text"
                  value={activeInfo.title || ''}
                  onChange={e => updateDraftInfo({ title: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Campus</label>
                <input
                  type="text"
                  value={activeInfo.campus || ''}
                  onChange={e => updateDraftInfo({ campus: e.target.value })}
                  placeholder="e.g. TTP"
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Academic Year</label>
                <input
                  type="text"
                  value={activeInfo.academicYear || ''}
                  onChange={e => updateDraftInfo({ academicYear: e.target.value })}
                  placeholder="e.g. 2023-2024"
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Subject / Teacher</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={activeInfo.subject || ''}
                    onChange={e => updateDraftInfo({ subject: e.target.value })}
                    placeholder="Subject"
                    className="w-full px-2 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <input
                    type="text"
                    value={activeInfo.teacherName || ''}
                    onChange={e => updateDraftInfo({ teacherName: e.target.value })}
                    placeholder="Teacher"
                    className="w-full px-2 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 border-t border-slate-100 pt-4">
            {/* 6 Criteria & 16 Sub-criteria */}
            <div className="lg:col-span-2">
              <h3 className="text-sm font-bold text-slate-900 mb-2.5">
                Detailed Assessment Rubric (Total 100 Points)
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {PRESENTATION_RUBRIC.map(c => (
                  <div
                    key={c.id}
                    className={`rounded-lg border p-3 ${
                      c.category === 'group'
                        ? 'bg-blue-50/40 border-blue-200'
                        : 'bg-teal-50/40 border-teal-200'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-bold text-slate-900">
                        {c.number}. {c.label}
                      </span>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                          c.category === 'group'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-teal-100 text-teal-800'
                        }`}
                      >
                        {c.max} pts ({c.category === 'group' ? 'Group' : 'Individual'})
                      </span>
                    </div>
                    <ul className="space-y-1 text-xs text-slate-600">
                      {c.subCriteria.map(sc => (
                        <li key={sc.key} className="flex items-center justify-between">
                          <span>• {sc.label}</span>
                          <span className="font-semibold text-slate-800">{sc.max} pts</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>

            {/* Grading Scale */}
            <div>
              <h3 className="text-sm font-bold text-slate-900 mb-2.5 flex items-center gap-1.5">
                <Award className="w-4 h-4 text-indigo-600" />
                Grading System
              </h3>
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="py-2 px-3 text-left">Score</th>
                      <th className="py-2 px-3 text-center">Grade</th>
                      <th className="py-2 px-3 text-left">Performance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {PRESENTATION_GRADE_SCALE.map(b => (
                      <tr key={b.grade} className="bg-white">
                        <td className="py-2 px-3 font-medium text-slate-700">
                          {b.min}–{b.max}
                        </td>
                        <td className="py-2 px-3 text-center">
                          <span
                            className={`inline-block px-2 py-0.5 rounded font-bold border ${b.badgeClass}`}
                          >
                            {b.grade}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-slate-700">{b.performance}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Evaluated Students</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">
            {stats.evaluatedCount}{' '}
            <span className="text-sm font-medium text-slate-400">/ {stats.totalStudents}</span>
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Group / Individual Average</p>
          <p className="text-lg font-bold text-slate-900 mt-1.5">
            <span className="text-blue-700">{stats.avgGroup.toFixed(1)}/{GROUP_MAX_SCORE}</span>
            <span className="text-slate-300 mx-1.5">|</span>
            <span className="text-teal-700">{stats.avgIndividual.toFixed(1)}/{INDIVIDUAL_MAX_SCORE}</span>
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Class Average Total</p>
          <div className="flex items-center gap-2 mt-1">
            <p className="text-2xl font-bold text-indigo-600">
              {stats.avgTotal.toFixed(1)}{' '}
              <span className="text-sm font-medium text-slate-400">/ {TOTAL_MAX_SCORE}</span>
            </p>
            {stats.evaluatedCount > 0 && (
              <span
                className={`text-xs font-bold px-2 py-0.5 rounded border ${
                  getPresentationGrade(stats.avgTotal).badgeClass
                }`}
              >
                {getPresentationGrade(stats.avgTotal).grade}
              </span>
            )}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Grade Distribution (A–F)</p>
          <div className="flex flex-wrap gap-1.5 mt-2">
            {PRESENTATION_GRADE_SCALE.map(b => (
              <span
                key={b.grade}
                className={`text-[11px] font-semibold px-1.5 py-0.5 rounded border ${b.badgeClass}`}
              >
                {b.grade}: {stats.gradeCounts[b.grade] || 0}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Filter & Sort Toolbar */}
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
              <option value="ALL">All Groups ({allGroups.length})</option>
              {allGroups.map(g => (
                <option key={g} value={g}>
                  {formatGroupLabel(g)}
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
              <option value="group">Order: Group</option>
              <option value="scoreDesc">Order: Highest Score</option>
            </select>
          </div>
        </div>
      </div>

      {/* Main Assessment Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[1160px]">
            <thead>
              {/* Group vs Individual Super-Header */}
              <tr className="text-[11px] font-bold uppercase tracking-wider border-b border-slate-200">
                <th colSpan={3} className="py-2 px-3 bg-slate-800 text-white">
                  Student &amp; Group Info
                </th>
                <th colSpan={3} className="py-2 px-2 text-center bg-blue-700 text-white border-l border-blue-600">
                  Group Score Assessment (40 pts)
                </th>
                <th colSpan={5} className="py-2 px-2 text-center bg-teal-700 text-white border-l border-teal-600">
                  Individual Score Assessment (60 pts)
                </th>
                <th colSpan={3} className="py-2 px-2 text-center bg-indigo-700 text-white border-l border-indigo-600">
                  Final Evaluation (100 pts)
                </th>
              </tr>

              {/* 6 Criteria Headers */}
              <tr className="bg-slate-100 border-b border-slate-200 text-xs font-semibold text-slate-700">
                <th className="py-2.5 px-2.5 text-center w-11">No.</th>
                <th className="py-2.5 px-3 min-w-[175px]">Student&apos;s Name</th>
                <th className="py-2.5 px-2 text-center w-24">Group</th>

                {/* Group Criteria */}
                <th className="py-2.5 px-2 text-center w-24 bg-blue-50/70 border-l border-slate-200">
                  <div>PPT Pres.</div>
                  <div className="text-[10px] font-normal text-blue-700">Max 25</div>
                </th>
                <th className="py-2.5 px-2 text-center w-24 bg-blue-50/70">
                  <div>Teamwork</div>
                  <div className="text-[10px] font-normal text-blue-700">Max 15</div>
                </th>
                <th className="py-2.5 px-2 text-center w-24 bg-blue-100/70 text-blue-900">
                  <div>Group</div>
                  <div className="text-[10px] font-normal text-blue-700">/ 40</div>
                </th>

                {/* Individual Criteria */}
                <th className="py-2.5 px-2 text-center w-24 bg-teal-50/70 border-l border-slate-200">
                  <div>Duration</div>
                  <div className="text-[10px] font-normal text-teal-700">Max 10</div>
                </th>
                <th className="py-2.5 px-2 text-center w-24 bg-teal-50/70">
                  <div>Pres. Skills</div>
                  <div className="text-[10px] font-normal text-teal-700">Max 20</div>
                </th>
                <th className="py-2.5 px-2 text-center w-24 bg-teal-50/70">
                  <div>Q&amp;A</div>
                  <div className="text-[10px] font-normal text-teal-700">Max 20</div>
                </th>
                <th className="py-2.5 px-2 text-center w-24 bg-teal-50/70">
                  <div>Audience Q</div>
                  <div className="text-[10px] font-normal text-teal-700">Max 10</div>
                </th>
                <th className="py-2.5 px-2 text-center w-24 bg-teal-100/70 text-teal-900">
                  <div>Individual</div>
                  <div className="text-[10px] font-normal text-teal-700">/ 60</div>
                </th>

                {/* Summary */}
                <th className="py-2.5 px-2 text-center w-20 bg-indigo-50 border-l border-slate-200 text-indigo-900">
                  <div>Total</div>
                  <div className="text-[10px] font-normal text-indigo-700">/ 100</div>
                </th>
                <th className="py-2.5 px-2 text-center w-32 bg-indigo-50 text-indigo-900">
                  Grade
                </th>
                <th className="py-2.5 px-2.5 text-center w-24 bg-indigo-50 text-indigo-900">
                  Rubric
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-200 text-sm">
              {displayedStudents.length === 0 ? (
                <tr>
                  <td colSpan={14} className="py-10 text-center text-slate-500">
                    No students match the selected filter in {activeClass.name}.
                  </td>
                </tr>
              ) : (
                displayedStudents.map((student, idx) => {
                  const rec = getRecord(student.id);
                  const calc = getPresentationScores(rec);
                  const evaluated = hasAnyPresentationScore(rec);
                  const gradeInfo = getPresentationGrade(calc.totalScore);
                  const rowBg = idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white';

                  const renderInputCell = (
                    field: CriterionField,
                    value: number | undefined,
                    max: number,
                    tintClass: string
                  ) => (
                    <td className={`py-2 px-1.5 text-center ${tintClass}`}>
                      {isEditing ? (
                        <input
                          type="number"
                          min={0}
                          max={max}
                          step="any"
                          inputMode="decimal"
                          value={value ?? ''}
                          onChange={e =>
                            handleCriterionScoreChange(student.id, field, e.target.value)
                          }
                          placeholder="-"
                          className="w-16 px-1.5 py-1.5 text-center text-sm border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      ) : (
                        <span className="font-medium text-slate-800">
                          {value !== undefined ? formatScoreNumber(value) : '—'}
                        </span>
                      )}
                    </td>
                  );

                  return (
                    <tr
                      key={student.id}
                      className={`${rowBg} hover:bg-indigo-50/25 transition-colors`}
                    >
                      <td className="py-2.5 px-2.5 text-center font-medium text-slate-500">
                        {student.displayNum}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-900">{student.name}</div>
                        {student.nameKhmer && (
                          <div className="text-xs text-slate-500">{student.nameKhmer}</div>
                        )}
                      </td>
                      <td className="py-2 px-2 text-center">
                        {isEditing ? (
                          <input
                            type="text"
                            list="presentation-group-options"
                            value={rec?.group ?? ''}
                            onChange={e =>
                              handleGroupOrQuestionsChange(student.id, 'group', e.target.value)
                            }
                            placeholder={presentationMode === 'group' ? 'Grp #' : 'Ind'}
                            className="w-20 px-2 py-1.5 text-center text-xs font-medium border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        ) : (
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-medium">
                            {rec?.group || '—'}
                          </span>
                        )}
                      </td>

                      {/* Group Criteria Cells */}
                      {renderInputCell(
                        'pptPresentation',
                        rec?.pptPresentation,
                        CRITERION_MAX_MAP.pptPresentation,
                        'bg-blue-50/25 border-l border-slate-200'
                      )}
                      {renderInputCell(
                        'teamwork',
                        rec?.teamwork,
                        CRITERION_MAX_MAP.teamwork,
                        'bg-blue-50/25'
                      )}
                      <td className="py-2 px-2 text-center bg-blue-50/60">
                        <span className="inline-block min-w-[2.5rem] px-2 py-1 rounded bg-blue-100 text-blue-900 font-bold text-xs">
                          {formatScoreNumber(calc.groupScore)}
                        </span>
                      </td>

                      {/* Individual Criteria Cells */}
                      {renderInputCell(
                        'duration',
                        rec?.duration,
                        CRITERION_MAX_MAP.duration,
                        'bg-teal-50/25 border-l border-slate-200'
                      )}
                      {renderInputCell(
                        'presentationSkills',
                        rec?.presentationSkills,
                        CRITERION_MAX_MAP.presentationSkills,
                        'bg-teal-50/25'
                      )}
                      {renderInputCell(
                        'answers',
                        rec?.answers,
                        CRITERION_MAX_MAP.answers,
                        'bg-teal-50/25'
                      )}
                      {renderInputCell(
                        'audienceQuestions',
                        rec?.audienceQuestions,
                        CRITERION_MAX_MAP.audienceQuestions,
                        'bg-teal-50/25'
                      )}
                      <td className="py-2 px-2 text-center bg-teal-50/60">
                        <span className="inline-block min-w-[2.5rem] px-2 py-1 rounded bg-teal-100 text-teal-900 font-bold text-xs">
                          {formatScoreNumber(calc.individualScore)}
                        </span>
                      </td>

                      {/* Total & Grade */}
                      <td className="py-2 px-2 text-center bg-indigo-50/40 border-l border-slate-200">
                        <span className="text-sm font-bold text-indigo-900">
                          {formatScoreNumber(calc.totalScore)}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-center bg-indigo-50/40">
                        {evaluated ? (
                          <div className="flex flex-col items-center leading-tight">
                            <span
                              className={`inline-block px-2 py-0.5 rounded text-xs font-bold border ${gradeInfo.badgeClass}`}
                            >
                              {gradeInfo.grade}
                            </span>
                            <span className="text-[10px] text-slate-600 mt-0.5">
                              {gradeInfo.performance}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-center bg-indigo-50/40">
                        <button
                          type="button"
                          onClick={() => setActiveRubricStudentId(student.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-600 hover:text-white transition-colors"
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          Rubric
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <datalist id="presentation-group-options">
          {allGroups.map(g => (
            <option key={g} value={g} />
          ))}
        </datalist>

        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-slate-400" />
            <span>
              All scores, group assignments, and notes auto-save as you enter them. Click <strong>Rubric</strong> on any student for all 16 sub-criteria and Q&amp;A notes.
            </span>
          </div>
          <span>
            Campus: <strong>{activeInfo.campus || '—'}</strong> • Academic Year:{' '}
            <strong>{activeInfo.academicYear || '—'}</strong>
          </span>
        </div>
      </div>

      {/* Detailed Student Sub-Criteria Rubric Modal */}
      {activeRubricStudent && (
        <StudentRubricModal
          studentName={activeRubricStudent.name}
          studentKhmerName={activeRubricStudent.nameKhmer}
          record={buildRecord(activeRubricStudent.id, {})}
          isGroupSyncEnabled={presentationMode === 'group' && syncGroupScores}
          allGroups={allGroups}
          onClose={() => setActiveRubricStudentId(null)}
          onApply={(updatedRec, syncGroup) => {
            const next = { ...draftRecords, [activeRubricStudent.id]: updatedRec };
            const changedRecords: PresentationRecord[] = [updatedRec];
            const grp = updatedRec.group?.trim() || '';
            if (syncGroup && grp) {
              rosterStudents.forEach(s => {
                if (s.id === activeRubricStudent.id) return;
                const mate = next[s.id];
                if ((mate?.group?.trim() || '') === grp) {
                  const mergedSub: PresentationSubScores = {
                    ...(mate?.subScores || {}),
                    contentAccuracy: updatedRec.subScores?.contentAccuracy,
                    organization: updatedRec.subScores?.organization,
                    visualDesign: updatedRec.subScores?.visualDesign,
                    creativity: updatedRec.subScores?.creativity,
                    equalParticipation: updatedRec.subScores?.equalParticipation,
                    cooperation: updatedRec.subScores?.cooperation,
                    groupCoordination: updatedRec.subScores?.groupCoordination
                  };
                  const updatedMate: PresentationRecord = {
                    ...buildRecord(s.id, {}),
                    ...mate,
                    pptPresentation: updatedRec.pptPresentation,
                    teamwork: updatedRec.teamwork,
                    subScores: mergedSub
                  };
                  next[s.id] = updatedMate;
                  changedRecords.push(updatedMate);
                }
              });
            }
            setDraftRecords(next);
            dispatch({ type: 'BULK_UPDATE_PRESENTATION_RECORDS', payload: changedRecords });
            stampAutoSaved();
            setActiveRubricStudentId(null);
          }}
        />
      )}

      {/* Group Creation & Group Scoring Drawer/Modal */}
      {showGroupManager && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2.5">
                <Users className="w-5 h-5 text-blue-600" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Manage Presentation Groups &amp; Group Scores
                  </h2>
                  <p className="text-xs text-slate-500">
                    Create groups, assign students, and enter shared Group scores (PPT Presentation /25 &amp; Teamwork /15)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGroupManager(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-6">
              {/* Create Group & Bulk Assign */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    1. Create New Group
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newGroupName}
                      onChange={e => setNewGroupName(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleCreateGroup();
                        }
                      }}
                      placeholder={`e.g. ${allGroups.length + 1} or Group A`}
                      className="flex-1 px-3 py-1.5 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      type="button"
                      onClick={handleCreateGroup}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700"
                    >
                      <Plus className="w-4 h-4" />
                      Add Group
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    2. Assign Checked Students to Group ({selectedStudentIdsForGroup.length} selected)
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={targetAssignGroup}
                      onChange={e => setTargetAssignGroup(e.target.value)}
                      className="flex-1 px-3 py-1.5 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">Select target group...</option>
                      {allGroups.map(g => (
                        <option key={g} value={g}>
                          {formatGroupLabel(g)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!(targetAssignGroup || newGroupName.trim()) || selectedStudentIdsForGroup.length === 0}
                      onClick={() => handleAssignSelectedToGroup(false)}
                      className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-semibold hover:bg-indigo-700 disabled:opacity-40"
                    >
                      Assign
                    </button>
                  </div>
                </div>
              </div>

              {/* Group Score Cards */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
                  Group Assessment Cards (Shared PPT Presentation + Teamwork = 40 pts)
                </h3>
                {allGroups.length === 0 ? (
                  <p className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-4">
                    No groups created yet. Add a group above or type a group number in the table.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {allGroups.map(grp => {
                      const members = rosterStudents.filter(
                        s => (draftRecords[s.id]?.group?.trim() || '') === grp
                      );
                      const sample = members.length > 0 ? draftRecords[members[0].id] : undefined;
                      const groupTotal =
                        (sample?.pptPresentation ?? 0) + (sample?.teamwork ?? 0);

                      return (
                        <div
                          key={grp}
                          className="border border-blue-200 bg-blue-50/30 rounded-xl p-3.5 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-bold text-sm text-slate-900">
                                {formatGroupLabel(grp)}
                              </span>
                              <span className="ml-2 text-xs text-slate-500">
                                ({members.length} member{members.length === 1 ? '' : 's'})
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 text-xs font-bold">
                                Group Score: {formatScoreNumber(groupTotal)} / 40
                              </span>
                              <button
                                type="button"
                                title={`Remove ${formatGroupLabel(grp)}`}
                                onClick={() => handleRemoveGroup(grp)}
                                className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="text-xs text-slate-600 line-clamp-2">
                            {members.length > 0
                              ? members.map(m => m.name).join(', ')
                              : 'No students assigned yet'}
                          </div>

                          {members.length > 0 && (
                            <div className="grid grid-cols-2 gap-2 pt-1">
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">
                                  PPT Presentation (Max 25)
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  max={25}
                                  step="any"
                                  value={sample?.pptPresentation ?? ''}
                                  onChange={e => {
                                    const raw = e.target.value;
                                    if (raw === '') {
                                      handleApplyGroupScores(grp, { clearPpt: true });
                                      return;
                                    }
                                    const val = Math.min(25, Math.max(0, Number(raw) || 0));
                                    handleApplyGroupScores(grp, { pptPresentation: val });
                                  }}
                                  className="w-full px-2.5 py-1 text-sm border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">
                                  Teamwork (Max 15)
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  max={15}
                                  step="any"
                                  value={sample?.teamwork ?? ''}
                                  onChange={e => {
                                    const raw = e.target.value;
                                    if (raw === '') {
                                      handleApplyGroupScores(grp, { clearTeamwork: true });
                                      return;
                                    }
                                    const val = Math.min(15, Math.max(0, Number(raw) || 0));
                                    handleApplyGroupScores(grp, { teamwork: val });
                                  }}
                                  className="w-full px-2.5 py-1 text-sm border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Student Checklist for Quick Group Assignment */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                  Class Roster (Select Students to Assign)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto border border-slate-200 rounded-xl p-3 bg-slate-50">
                  {rosterStudents.map(s => {
                    const checked = selectedStudentIdsForGroup.includes(s.id);
                    const grp = draftRecords[s.id]?.group?.trim();
                    return (
                      <label
                        key={s.id}
                        className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'bg-indigo-50 border-indigo-300 text-indigo-900'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={e => {
                              setSelectedStudentIdsForGroup(prev =>
                                e.target.checked
                                  ? [...prev, s.id]
                                  : prev.filter(id => id !== s.id)
                              );
                            }}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span className="truncate font-medium">
                            {s.displayNum}. {s.name}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {grp ? formatGroupLabel(grp) : 'Unassigned'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={handleDoneGroupManager}
                className="px-4 py-2 bg-slate-800 text-white rounded-lg text-sm font-semibold hover:bg-slate-900"
              >
                {selectedStudentIdsForGroup.length > 0 && (targetAssignGroup || newGroupName.trim())
                  ? `Assign (${selectedStudentIdsForGroup.length}) & Done`
                  : 'Done'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface StudentRubricModalProps {
  studentName: string;
  studentKhmerName?: string;
  record: PresentationRecord;
  isGroupSyncEnabled: boolean;
  allGroups: string[];
  onClose: () => void;
  onApply: (updatedRecord: PresentationRecord, syncGroup: boolean) => void;
}

const StudentRubricModal: React.FC<StudentRubricModalProps> = ({
  studentName,
  studentKhmerName,
  record,
  isGroupSyncEnabled,
  allGroups,
  onClose,
  onApply
}) => {
  const [localRec, setLocalRec] = useState<PresentationRecord>(() => ({
    ...record,
    subScores: { ...(record.subScores || {}) }
  }));
  const [syncGroupOnApply, setSyncGroupOnApply] = useState(
    isGroupSyncEnabled && Boolean(record.group?.trim())
  );

  const calc = useMemo(() => getPresentationScores(localRec), [localRec]);
  const gradeInfo = useMemo(
    () => getPresentationGrade(calc.totalScore),
    [calc.totalScore]
  );

  const handleSubScoreChange = (
    criterion: CriterionDef,
    subKey: keyof PresentationSubScores,
    subMax: number,
    raw: string
  ) => {
    const parsed = raw.trim() === '' ? undefined : Number(raw);
    if (parsed !== undefined && !Number.isFinite(parsed)) return;

    const clampedSub =
      parsed === undefined ? undefined : clampScore(parsed, subMax);

    setLocalRec(prev => {
      const nextSubScores: PresentationSubScores = {
        ...(prev.subScores || {}),
        [subKey]: clampedSub
      };
      const newCriterionTotal = sumCriterionSubScores(nextSubScores, criterion);
      return {
        ...prev,
        [criterion.id]: newCriterionTotal,
        subScores: nextSubScores
      };
    });
  };

  const handleDirectCriterionChange = (
    criterion: CriterionDef,
    raw: string
  ) => {
    const parsed = raw.trim() === '' ? undefined : Number(raw);
    if (parsed !== undefined && !Number.isFinite(parsed)) return;
    const clamped =
      parsed === undefined ? undefined : clampScore(parsed, criterion.max);

    setLocalRec(prev => {
      const nextSubScores: PresentationSubScores = { ...(prev.subScores || {}) };
      criterion.subCriteria.forEach(sc => {
        delete nextSubScores[sc.key];
      });
      return {
        ...prev,
        [criterion.id]: clamped,
        subScores: nextSubScores
      };
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {studentName}
              {studentKhmerName && (
                <span className="ml-2 text-sm font-normal text-slate-500">
                  ({studentKhmerName})
                </span>
              )}
            </h2>
            <div className="flex flex-wrap items-center gap-3 mt-1 text-xs">
              <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 font-semibold">
                Group: {formatScoreNumber(calc.groupScore)} / 40
              </span>
              <span className="px-2 py-0.5 rounded bg-teal-100 text-teal-900 font-semibold">
                Individual: {formatScoreNumber(calc.individualScore)} / 60
              </span>
              <span className="px-2.5 py-0.5 rounded bg-indigo-100 text-indigo-900 font-bold">
                Total: {formatScoreNumber(calc.totalScore)} / 100
              </span>
              <span
                className={`px-2 py-0.5 rounded font-bold border ${gradeInfo.badgeClass}`}
              >
                Grade {gradeInfo.grade} • {gradeInfo.performance}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5">
          {/* Group selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3">
            <div className="flex items-center gap-2">
              <label className="text-xs font-bold text-slate-700">Group:</label>
              <input
                type="text"
                list="modal-group-list"
                value={localRec.group ?? ''}
                onChange={e =>
                  setLocalRec(prev => ({ ...prev, group: e.target.value || undefined }))
                }
                placeholder="Group # or Individual"
                className="w-32 px-2.5 py-1 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <datalist id="modal-group-list">
                {allGroups.map(g => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </div>

            {localRec.group?.trim() && (
              <label className="inline-flex items-center gap-2 text-xs font-medium text-blue-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncGroupOnApply}
                  onChange={e => setSyncGroupOnApply(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>
                  Apply PPT Presentation &amp; Teamwork scores to all members of Group{' '}
                  {localRec.group.trim()}
                </span>
              </label>
            )}
          </div>

          {/* 6 Criteria with Sub-Criteria */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {PRESENTATION_RUBRIC.map(c => {
              const cVal = localRec[c.id];
              const isGroup = c.category === 'group';
              return (
                <div
                  key={c.id}
                  className={`rounded-xl border p-4 space-y-3 ${
                    isGroup
                      ? 'border-blue-200 bg-blue-50/25'
                      : 'border-teal-200 bg-teal-50/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 pb-2">
                    <div>
                      <div className="text-sm font-bold text-slate-900">
                        {c.number}. {c.label}
                      </div>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider ${
                          isGroup ? 'text-blue-700' : 'text-teal-700'
                        }`}
                      >
                        {isGroup ? 'Group Criterion' : 'Individual Criterion'} • Max {c.max} pts
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        max={c.max}
                        step="any"
                        value={cVal ?? ''}
                        onChange={e => handleDirectCriterionChange(c, e.target.value)}
                        placeholder="-"
                        className="w-16 px-2 py-1 text-center font-bold text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      <span className="text-xs font-semibold text-slate-500">/ {c.max}</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {c.subCriteria.map(sc => {
                      const subVal = localRec.subScores?.[sc.key];
                      return (
                        <div
                          key={sc.key}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <label className="text-slate-700 font-medium">{sc.label}</label>
                          <div className="flex items-center gap-1 shrink-0">
                            <input
                              type="number"
                              min={0}
                              max={sc.max}
                              step="any"
                              value={subVal ?? ''}
                              onChange={e =>
                                handleSubScoreChange(c, sc.key, sc.max, e.target.value)
                              }
                              placeholder="-"
                              className="w-14 px-1.5 py-1 text-center text-xs border border-slate-200 rounded bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                            <span className="text-[11px] text-slate-400 w-7">/{sc.max}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Q&A & Audience Questions Notes */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Questions &amp; Presenter Notes
            </label>
            <textarea
              rows={3}
              value={localRec.questions ?? ''}
              onChange={e =>
                setLocalRec(prev => ({ ...prev, questions: e.target.value || undefined }))
              }
              placeholder="Record audience questions, Q&A notes, or teacher feedback..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white text-slate-700 border border-slate-200 rounded-lg text-sm font-medium hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onApply(localRec, syncGroupOnApply)}
            className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 shadow-sm"
          >
            Apply Rubric Scores
          </button>
        </div>
      </div>
    </div>
  );
};

export default Presentation;
