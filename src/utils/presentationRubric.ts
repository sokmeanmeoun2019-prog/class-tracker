import { PresentationRecord, PresentationSubScores } from '../types';

export interface SubCriterionDef {
  key: keyof PresentationSubScores;
  label: string;
  max: number;
}

export interface CriterionDef {
  id: 'pptPresentation' | 'duration' | 'teamwork' | 'presentationSkills' | 'answers' | 'audienceQuestions';
  number: number;
  label: string;
  shortLabel: string;
  max: number;
  category: 'group' | 'individual';
  subCriteria: SubCriterionDef[];
}

export const PRESENTATION_RUBRIC: CriterionDef[] = [
  {
    id: 'pptPresentation',
    number: 1,
    label: 'PPT Presentation',
    shortLabel: 'PPT Presentation',
    max: 25,
    category: 'group',
    subCriteria: [
      { key: 'contentAccuracy', label: 'Content accuracy', max: 10 },
      { key: 'organization', label: 'Organization', max: 5 },
      { key: 'visualDesign', label: 'Visual design', max: 5 },
      { key: 'creativity', label: 'Creativity', max: 5 }
    ]
  },
  {
    id: 'duration',
    number: 2,
    label: 'Presentation Duration',
    shortLabel: 'Duration',
    max: 10,
    category: 'individual',
    subCriteria: [
      { key: 'timeManagement', label: 'Finishes within the allocated presentation time', max: 10 }
    ]
  },
  {
    id: 'teamwork',
    number: 3,
    label: 'Teamwork',
    shortLabel: 'Teamwork',
    max: 15,
    category: 'group',
    subCriteria: [
      { key: 'equalParticipation', label: 'Equal participation', max: 5 },
      { key: 'cooperation', label: 'Cooperation', max: 5 },
      { key: 'groupCoordination', label: 'Group coordination', max: 5 }
    ]
  },
  {
    id: 'presentationSkills',
    number: 4,
    label: 'Presentation Skills',
    shortLabel: 'Pres. Skills',
    max: 20,
    category: 'individual',
    subCriteria: [
      { key: 'confidence', label: 'Confidence', max: 5 },
      { key: 'communication', label: 'Communication', max: 5 },
      { key: 'voiceClarity', label: 'Voice clarity', max: 5 },
      { key: 'bodyLanguage', label: 'Body language', max: 5 }
    ]
  },
  {
    id: 'answers',
    number: 5,
    label: 'Questions & Answers',
    shortLabel: 'Q&A',
    max: 20,
    category: 'individual',
    subCriteria: [
      { key: 'answerAccuracy', label: 'Answer accuracy', max: 10 },
      { key: 'explanation', label: 'Explanation', max: 5 },
      { key: 'criticalThinking', label: 'Critical thinking', max: 5 }
    ]
  },
  {
    id: 'audienceQuestions',
    number: 6,
    label: 'Audience Questions',
    shortLabel: 'Audience Q',
    max: 10,
    category: 'individual',
    subCriteria: [
      { key: 'relevance', label: 'Relevance of questions', max: 5 },
      { key: 'qualityClarity', label: 'Quality and clarity', max: 5 }
    ]
  }
];

export const PRESENTATION_GRADE_SCALE = [
  { min: 90, max: 100, grade: 'A', performance: 'Excellent', badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  { min: 80, max: 89, grade: 'B', performance: 'Very Good', badgeClass: 'bg-blue-100 text-blue-800 border-blue-200' },
  { min: 70, max: 79, grade: 'C', performance: 'Good', badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200' },
  { min: 60, max: 69, grade: 'D', performance: 'Satisfactory', badgeClass: 'bg-amber-100 text-amber-800 border-amber-200' },
  { min: 50, max: 59, grade: 'E', performance: 'Needs Improvement', badgeClass: 'bg-orange-100 text-orange-800 border-orange-200' },
  { min: 0, max: 49, grade: 'F', performance: 'Unsatisfactory', badgeClass: 'bg-rose-100 text-rose-800 border-rose-200' }
] as const;

export const CRITERION_MAX_MAP: Record<CriterionDef['id'], number> = {
  pptPresentation: 25,
  duration: 10,
  teamwork: 15,
  presentationSkills: 20,
  answers: 20,
  audienceQuestions: 10
};

export const GROUP_MAX_SCORE = 40;       // PPT Presentation (25) + Teamwork (15)
export const INDIVIDUAL_MAX_SCORE = 60;  // Duration (10) + Presentation Skills (20) + Q&A (20) + Audience Questions (10)
export const TOTAL_MAX_SCORE = 100;

export function clampScore(value: number | undefined, max: number): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(0, Math.round(value * 100) / 100));
}

export function sumCriterionSubScores(
  subScores: PresentationSubScores | undefined,
  criterion: CriterionDef
): number | undefined {
  if (!subScores) return undefined;
  let hasAny = false;
  let sum = 0;
  for (const sub of criterion.subCriteria) {
    const val = subScores[sub.key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      hasAny = true;
      sum += clampScore(val, sub.max) ?? 0;
    }
  }
  if (!hasAny) return undefined;
  return clampScore(sum, criterion.max);
}

export function getPresentationScores(rec?: PresentationRecord) {
  const ppt = clampScore(rec?.pptPresentation, CRITERION_MAX_MAP.pptPresentation) ?? 0;
  const teamwork = clampScore(rec?.teamwork, CRITERION_MAX_MAP.teamwork) ?? 0;
  const duration = clampScore(rec?.duration, CRITERION_MAX_MAP.duration) ?? 0;
  const skills = clampScore(rec?.presentationSkills, CRITERION_MAX_MAP.presentationSkills) ?? 0;
  const answers = clampScore(rec?.answers, CRITERION_MAX_MAP.answers) ?? 0;
  const audienceQ = clampScore(rec?.audienceQuestions, CRITERION_MAX_MAP.audienceQuestions) ?? 0;

  const groupScore = Math.round((ppt + teamwork) * 100) / 100;
  const individualScore = Math.round((duration + skills + answers + audienceQ) * 100) / 100;
  const totalScore = Math.round((groupScore + individualScore) * 100) / 100;

  return {
    ppt,
    teamwork,
    duration,
    skills,
    answers,
    audienceQ,
    groupScore,
    individualScore,
    totalScore
  };
}

export function hasAnyPresentationScore(rec?: PresentationRecord): boolean {
  if (!rec) return false;
  return (
    rec.pptPresentation !== undefined ||
    rec.duration !== undefined ||
    rec.teamwork !== undefined ||
    rec.presentationSkills !== undefined ||
    rec.answers !== undefined ||
    rec.audienceQuestions !== undefined
  );
}

export function getPresentationGrade(score: number) {
  for (const band of PRESENTATION_GRADE_SCALE) {
    if (score >= band.min) {
      return band;
    }
  }
  return PRESENTATION_GRADE_SCALE[PRESENTATION_GRADE_SCALE.length - 1];
}

export function formatScoreNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}
