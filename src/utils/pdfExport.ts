import { Class, GradingSettings, ParticipationRecord, PresentationRecord, PresentationSheetInfo, Quarter, ScoreRecord, Student } from '../types';
import { getStudentQuarterTotal } from './calculations';
import { drawWisLogoOnCanvas } from './export';
import {
  PRESENTATION_GRADE_SCALE,
  CRITERION_MAX_MAP,
  clampScore,
  getPresentationScores,
  hasAnyPresentationScore,
  getPresentationGrade,
  formatScoreNumber
} from './presentationRubric';

interface PdfPageImage {
  jpegBytes: Uint8Array;
  width: number;
  height: number;
}

const KHMER_MUOL_FONT_STACK =
  "'Khmer OS Muol Light', 'Khmer OS Muol', 'Moul', 'Khmer OS Siemreap', 'Leelawadee UI', sans-serif";
const KHMER_FONT_STACK =
  "'Khmer OS Battambang', 'Khmer OS Siemreap', 'Leelawadee UI', 'Noto Sans Khmer', Arial, sans-serif";
const LATIN_FONT_STACK = "'Calibri', 'Segoe UI', Arial, sans-serif";

/**
 * Assembles a valid PDF 1.4 binary document embedding one JPEG image per A4 Landscape page.
 * Uses exact 20-byte xref table entries so desktop PDF readers open cleanly without prompts.
 */
function buildPdfFromJpegPages(pages: PdfPageImage[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };

  const pushAscii = (text: string) => {
    pushBytes(encoder.encode(text));
  };

  // A4 Landscape dimensions in PDF points (297mm x 210mm)
  const PAGE_W = '841.89';
  const PAGE_H = '595.28';

  const pageCount = pages.length;
  const totalObjs = 3 + pageCount * 3; // 0 (free) + 1 (Catalog) + 2 (Pages) + 3 per page
  const offsets: number[] = new Array(totalObjs).fill(0);

  // Header
  pushAscii('%PDF-1.4\n');
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object 1: Catalog
  offsets[1] = offset;
  pushAscii('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Object 2: Pages
  const kidsRefs = pages.map((_, p) => `${3 + p * 3} 0 R`).join(' ');
  offsets[2] = offset;
  pushAscii(`2 0 obj\n<< /Type /Pages /Kids [${kidsRefs}] /Count ${pageCount} >>\nendobj\n`);

  // Page + Image XObject + Content Stream per page
  pages.forEach((page, p) => {
    const pageObjId = 3 + p * 3;
    const imgObjId = pageObjId + 1;
    const contentObjId = pageObjId + 2;

    // Page object
    offsets[pageObjId] = offset;
    pushAscii(
      `${pageObjId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        `/Resources << /XObject << /Im${p} ${imgObjId} 0 R >> >> ` +
        `/Contents ${contentObjId} 0 R >>\nendobj\n`
    );

    // JPEG Image XObject
    offsets[imgObjId] = offset;
    pushAscii(
      `${imgObjId} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.length} >>\nstream\n`
    );
    pushBytes(page.jpegBytes);
    pushAscii('\nendstream\nendobj\n');

    // Drawing instructions fitting image cleanly to A4 Landscape
    const contentStream = `q\n${PAGE_W} 0 0 ${PAGE_H} 0 0 cm\n/Im${p} Do\nQ\n`;
    offsets[contentObjId] = offset;
    pushAscii(
      `${contentObjId} 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`
    );
  });

  // Cross-reference table
  const xrefStart = offset;
  pushAscii(`xref\n0 ${totalObjs}\n`);
  pushAscii('0000000000 65535 f \n');
  for (let i = 1; i < totalObjs; i++) {
    pushAscii(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  pushAscii(
    `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  );

  // Merge chunks into single Uint8Array
  const result = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) {
    result.set(chunk, pos);
    pos += chunk.length;
  }
  return result;
}

function drawFitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  fontWeight: string,
  baseSize: number,
  fontFamily: string,
  align: CanvasTextAlign = 'left'
) {
  if (!text) return;
  let size = baseSize;
  ctx.font = `${fontWeight} ${size}px ${fontFamily}`;
  while (size > 11 && ctx.measureText(text).width > maxWidth) {
    size -= 1;
    ctx.font = `${fontWeight} ${size}px ${fontFamily}`;
  }
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y, maxWidth);
}

/**
 * Generates and automatically downloads an A4 Landscape PDF matching the WIS Quarter Score List sheet,
 * including school logo, Khmer Unicode names, Group III, black borders, and alternating zebra rows.
 */
export async function exportQuarterScoreSheetPdf(params: {
  students: (Student & { displayNum: number })[];
  scores: ScoreRecord[];
  records: ParticipationRecord[];
  classObj: Class;
  quarter: Quarter;
  settings: GradingSettings;
  teacherName?: string;
  subject?: string;
}): Promise<void> {
  const { students, scores, records, classObj, quarter, settings, teacherName = '', subject = '' } =
    params;

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed cleanly even if font readiness check rejects
    }
  }

  const CANVAS_W = 2338; // 200 DPI A4 Landscape (297mm = 841.89pt)
  const CANVAS_H = 1654; // 200 DPI A4 Landscape (210mm = 595.28pt)
  const MARGIN_X = 77;
  const MARGIN_Y = 56;
  const TABLE_W = CANVAS_W - MARGIN_X * 2; // 2184px
  // Exact 12pt physical size on A4 Landscape (12 * 2338 / 841.89 = 33.3px)
  const FONT_12PT = 33;

  const colWidths = [
    52,  // N°
    430, // Name
    310, // ឈ្មោះ
    56,  // Sex
    66,  // Group
    58,  // Conduct
    54,  // C.P.
    72, 72, 72, 72, 72, 72, // Homework 1-6 (432)
    72, 72, 72, 72, 72, 72, // Quizzes 1-6 (432)
    98, 98, 98              // Monthly Test 1-3 (294)
  ];

  const colXs: number[] = [];
  let runningX = MARGIN_X;
  for (const w of colWidths) {
    colXs.push(runningX);
    runningX += w;
  }

  const classScores = scores.filter(
    s => (!s.classId || s.classId === classObj.id) && Number(s.quarter) === Number(quarter)
  );

  const HEADER_BLOCK_H = 300;
  const HDR_ROW1_H = 88;
  const HDR_ROW2_H = 44;
  const DATA_ROW_H = 52;
  const firstPageDataStartY = MARGIN_Y + HEADER_BLOCK_H + HDR_ROW1_H + HDR_ROW2_H;
  const nextPageDataStartY = MARGIN_Y + HDR_ROW1_H + HDR_ROW2_H;
  const rowsOnFirstPage = Math.max(
    1,
    Math.floor((CANVAS_H - MARGIN_Y - 30 - firstPageDataStartY) / DATA_ROW_H)
  );
  const rowsOnNextPages = Math.max(
    1,
    Math.floor((CANVAS_H - MARGIN_Y - 30 - nextPageDataStartY) / DATA_ROW_H)
  );

  const pageChunks: { startIndex: number; students: (Student & { displayNum: number })[] }[] = [];
  if (students.length === 0) {
    pageChunks.push({ startIndex: 0, students: [] });
  } else {
    let cursor = 0;
    while (cursor < students.length) {
      const limit = pageChunks.length === 0 ? rowsOnFirstPage : rowsOnNextPages;
      pageChunks.push({
        startIndex: cursor,
        students: students.slice(cursor, cursor + limit)
      });
      cursor += limit;
    }
  }

  const totalPages = pageChunks.length;
  const pdfPages: PdfPageImage[] = [];

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const chunk = pageChunks[pageIdx];
    const isFirstPage = pageIdx === 0;
    const TABLE_START_Y = isFirstPage ? MARGIN_Y + HEADER_BLOCK_H : MARGIN_Y;
    const DATA_START_Y = TABLE_START_Y + HDR_ROW1_H + HDR_ROW2_H;

    const canvas = document.createElement('canvas');
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    // Fill solid white background (required for JPEG)
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // 1 & 2. School Logo, Letterhead, Black Banner & Metadata — first page only
    if (isFirstPage) {
      await drawWisLogoOnCanvas(ctx, MARGIN_X + 74, MARGIN_Y - 6, 192, 204);

      ctx.fillStyle = '#000000';
      drawFitText(
        ctx,
        'សាលាវ៉េស្ទើនអន្តរជាតិ',
        MARGIN_X + 170,
        MARGIN_Y + 216,
        380,
        'normal',
        FONT_12PT,
        KHMER_MUOL_FONT_STACK,
        'center'
      );
      drawFitText(
        ctx,
        "Registrar's Office",
        MARGIN_X + 170,
        MARGIN_Y + 250,
        340,
        'bold',
        FONT_12PT,
        LATIN_FONT_STACK,
        'center'
      );
      drawFitText(
        ctx,
        'STD',
        MARGIN_X + 170,
        MARGIN_Y + 282,
        180,
        'bold',
        FONT_12PT,
        LATIN_FONT_STACK,
        'center'
      );

      // 2. Top-Right Black Banner & Metadata (12pt)
      const bannerX = CANVAS_W - MARGIN_X - 920;
      const bannerW = 920;
      ctx.fillStyle = '#000000';
      ctx.fillRect(bannerX, MARGIN_Y + 42, bannerW, 52);

      ctx.fillStyle = '#FFFFFF';
      const khmerBannerPart = 'តារាងសម្រង់ពិន្ទុ';
      const englishBannerPart = ' / Score List';
      ctx.font = `normal ${FONT_12PT}px ${KHMER_MUOL_FONT_STACK}`;
      const khmerBannerW = ctx.measureText(khmerBannerPart).width;
      ctx.font = `bold ${FONT_12PT}px ${LATIN_FONT_STACK}`;
      const englishBannerW = ctx.measureText(englishBannerPart).width;
      const totalBannerTextW = khmerBannerW + englishBannerW;
      const bannerStartX = bannerX + (bannerW - totalBannerTextW) / 2;
      const bannerMidY = MARGIN_Y + 68;

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `normal ${FONT_12PT}px ${KHMER_MUOL_FONT_STACK}`;
      ctx.fillText(khmerBannerPart, bannerStartX, bannerMidY);
      ctx.font = `bold ${FONT_12PT}px ${LATIN_FONT_STACK}`;
      ctx.fillText(englishBannerPart, bannerStartX + khmerBannerW, bannerMidY);

      ctx.fillStyle = '#111827';
      const metaLabelX = bannerX;
      const metaValX = bannerX + 245;

      // Teacher Name
      drawFitText(ctx, 'Teacher Name', metaLabelX, MARGIN_Y + 128, 235, 'bold', FONT_12PT, LATIN_FONT_STACK, 'left');
      drawFitText(ctx, teacherName || '', metaValX, MARGIN_Y + 128, 660, 'bold', FONT_12PT, KHMER_FONT_STACK, 'left');

      // Subject
      drawFitText(ctx, 'Subject', metaLabelX, MARGIN_Y + 170, 235, 'bold', FONT_12PT, LATIN_FONT_STACK, 'left');
      drawFitText(ctx, subject || '', metaValX, MARGIN_Y + 170, 660, 'bold', FONT_12PT, KHMER_FONT_STACK, 'left');

      // Grade & Quarter
      drawFitText(ctx, 'Grade', metaLabelX, MARGIN_Y + 212, 235, 'bold', FONT_12PT, LATIN_FONT_STACK, 'left');
      drawFitText(ctx, classObj.name, metaValX + 75, MARGIN_Y + 212, 210, 'bold', FONT_12PT, LATIN_FONT_STACK, 'center');
      drawFitText(ctx, 'For :', bannerX + 520, MARGIN_Y + 212, 110, 'bold', FONT_12PT, LATIN_FONT_STACK, 'left');
      drawFitText(
        ctx,
        `Quarter ${quarter}`,
        bannerX + 630,
        MARGIN_Y + 212,
        280,
        'bold',
        FONT_12PT,
        LATIN_FONT_STACK,
        'left'
      );
    }

    // 3. Table Header Backgrounds (#F3F4F6)
    ctx.fillStyle = '#F3F4F6';
    ctx.fillRect(MARGIN_X, TABLE_START_Y, TABLE_W, HDR_ROW1_H + HDR_ROW2_H);

    // Draw Header Text (12pt)
    ctx.fillStyle = '#000000';
    const mergedHdrMidY = TABLE_START_Y + (HDR_ROW1_H + HDR_ROW2_H) / 2;

    drawFitText(ctx, 'N°', colXs[0] + colWidths[0] / 2, mergedHdrMidY, colWidths[0] - 8, 'bold', FONT_12PT, LATIN_FONT_STACK, 'center');
    drawFitText(ctx, 'Name', colXs[1] + colWidths[1] / 2, mergedHdrMidY, colWidths[1] - 16, 'bold', FONT_12PT, LATIN_FONT_STACK, 'center');
    drawFitText(ctx, 'ឈ្មោះ', colXs[2] + colWidths[2] / 2, mergedHdrMidY, colWidths[2] - 16, 'bold', FONT_12PT, KHMER_FONT_STACK, 'center');

    // Vertical Sex + Khmer ភេទ
    ctx.save();
    ctx.translate(colXs[3] + colWidths[3] / 2, TABLE_START_Y + 42);
    ctx.rotate(Math.PI / 2);
    ctx.font = `bold ${FONT_12PT}px ${LATIN_FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Sex', 0, 0);
    ctx.restore();
    drawFitText(ctx, 'ភេទ', colXs[3] + colWidths[3] / 2, TABLE_START_Y + 106, colWidths[3] - 4, 'bold', FONT_12PT, KHMER_FONT_STACK, 'center');

    // Vertical Group + Khmer ក្រុម
    ctx.save();
    ctx.translate(colXs[4] + colWidths[4] / 2, TABLE_START_Y + 44);
    ctx.rotate(Math.PI / 2);
    ctx.font = `bold ${FONT_12PT}px ${LATIN_FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Group', 0, 0, 82);
    ctx.restore();
    drawFitText(ctx, 'ក្រុម', colXs[4] + colWidths[4] / 2, TABLE_START_Y + 106, colWidths[4] - 4, 'bold', FONT_12PT, KHMER_FONT_STACK, 'center');

    // Vertical Conduct
    ctx.save();
    ctx.translate(colXs[5] + colWidths[5] / 2, mergedHdrMidY);
    ctx.rotate(Math.PI / 2);
    ctx.font = `bold ${FONT_12PT}px ${LATIN_FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Conduct', 0, 0, HDR_ROW1_H + HDR_ROW2_H - 12);
    ctx.restore();

    // Vertical C.P.
    ctx.save();
    ctx.translate(colXs[6] + colWidths[6] / 2, mergedHdrMidY);
    ctx.rotate(Math.PI / 2);
    ctx.font = `bold ${FONT_12PT}px ${LATIN_FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('C.P.', 0, 0, HDR_ROW1_H + HDR_ROW2_H - 12);
    ctx.restore();

    // Group Header Titles (Row 1 - 12pt)
    const hwSpanW = colWidths.slice(7, 13).reduce((a, b) => a + b, 0);
    const quizSpanW = colWidths.slice(13, 19).reduce((a, b) => a + b, 0);
    const testSpanW = colWidths.slice(19, 22).reduce((a, b) => a + b, 0);

    drawFitText(
      ctx,
      'កិច្ចការផ្ទះ / Homework',
      colXs[7] + hwSpanW / 2,
      TABLE_START_Y + HDR_ROW1_H / 2,
      hwSpanW - 16,
      'bold',
      FONT_12PT,
      KHMER_FONT_STACK,
      'center'
    );
    drawFitText(
      ctx,
      'តេស្តខ្លី / Quizzes',
      colXs[13] + quizSpanW / 2,
      TABLE_START_Y + HDR_ROW1_H / 2,
      quizSpanW - 16,
      'bold',
      FONT_12PT,
      KHMER_FONT_STACK,
      'center'
    );
    drawFitText(
      ctx,
      'Monthly Test',
      colXs[19] + testSpanW / 2,
      TABLE_START_Y + 26,
      testSpanW - 12,
      'bold',
      FONT_12PT,
      LATIN_FONT_STACK,
      'center'
    );
    drawFitText(
      ctx,
      'តេស្តប្រចាំខែ',
      colXs[19] + testSpanW / 2,
      TABLE_START_Y + 62,
      testSpanW - 12,
      'bold',
      FONT_12PT,
      KHMER_FONT_STACK,
      'center'
    );

    // Sub-numbers Row 2 (12pt)
    const subRowMidY = TABLE_START_Y + HDR_ROW1_H + HDR_ROW2_H / 2;
    for (let i = 0; i < 6; i++) {
      drawFitText(ctx, String(i + 1), colXs[7 + i] + colWidths[7 + i] / 2, subRowMidY, colWidths[7 + i] - 8, 'bold', FONT_12PT, LATIN_FONT_STACK, 'center');
      drawFitText(ctx, String(i + 1), colXs[13 + i] + colWidths[13 + i] / 2, subRowMidY, colWidths[13 + i] - 8, 'bold', FONT_12PT, LATIN_FONT_STACK, 'center');
    }
    for (let i = 0; i < 3; i++) {
      drawFitText(ctx, String(i + 1), colXs[19 + i] + colWidths[19 + i] / 2, subRowMidY, colWidths[19 + i] - 8, 'bold', FONT_12PT, LATIN_FONT_STACK, 'center');
    }

    // 4. Student Rows with Alternating White (#FFFFFF) / Light Gray (#F2F2F2) at 12pt
    const pageStudents = chunk.students;

    pageStudents.forEach((student, localIdx) => {
      const globalIdx = chunk.startIndex + localIdx;
      const rowY = DATA_START_Y + localIdx * DATA_ROW_H;
      const midY = rowY + DATA_ROW_H / 2;

      ctx.fillStyle = globalIdx % 2 === 0 ? '#FFFFFF' : '#F2F2F2';
      ctx.fillRect(MARGIN_X, rowY, TABLE_W, DATA_ROW_H);

      const score = classScores.find(s => s.studentId === student.id);
      const rawCp = getStudentQuarterTotal(records, student.id, quarter);
      const cappedCp = Math.min(rawCp, settings.maxScores?.cp || 10);
      const cpDisplay =
        score?.cpScore !== undefined
          ? String(score.cpScore)
          : rawCp > 0
          ? String(cappedCp)
          : '';
      const sexShort =
        student.sex === 'Male' ? 'M' : student.sex === 'Female' ? 'F' : student.sex || '';
      const groupVal = student.group && student.group.trim() !== '' ? student.group : 'III';

      ctx.fillStyle = '#000000';
      drawFitText(ctx, String(student.displayNum), colXs[0] + colWidths[0] / 2, midY, colWidths[0] - 8, 'normal', FONT_12PT, LATIN_FONT_STACK, 'center');
      drawFitText(ctx, student.name, colXs[1] + 10, midY, colWidths[1] - 20, '600', FONT_12PT, LATIN_FONT_STACK, 'left');
      drawFitText(ctx, student.nameKhmer || '', colXs[2] + 10, midY, colWidths[2] - 20, 'normal', FONT_12PT, KHMER_FONT_STACK, 'left');
      drawFitText(ctx, sexShort, colXs[3] + colWidths[3] / 2, midY, colWidths[3] - 8, '600', FONT_12PT, LATIN_FONT_STACK, 'center');
      drawFitText(ctx, groupVal, colXs[4] + colWidths[4] / 2, midY, colWidths[4] - 8, '600', FONT_12PT, LATIN_FONT_STACK, 'center');
      drawFitText(ctx, score?.conduct !== undefined ? String(score.conduct) : '', colXs[5] + colWidths[5] / 2, midY, colWidths[5] - 8, '600', FONT_12PT, LATIN_FONT_STACK, 'center');
      drawFitText(ctx, cpDisplay, colXs[6] + colWidths[6] / 2, midY, colWidths[6] - 8, '600', FONT_12PT, LATIN_FONT_STACK, 'center');

      const slots: (number | undefined)[] = [
        score?.hw1, score?.hw2, score?.hw3, score?.hw4, score?.hw5, score?.hw6,
        score?.quiz1, score?.quiz2, score?.quiz3, score?.quiz4, score?.quiz5, score?.quiz6,
        score?.test1, score?.test2, score?.test3
      ];
      slots.forEach((val, sIdx) => {
        if (val !== undefined) {
          drawFitText(
            ctx,
            String(val),
            colXs[7 + sIdx] + colWidths[7 + sIdx] / 2,
            midY,
            colWidths[7 + sIdx] - 8,
            '600',
            FONT_12PT,
            LATIN_FONT_STACK,
            'center'
          );
        }
      });
    });

    // Empty message if 0 students
    if (students.length === 0) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(MARGIN_X, DATA_START_Y, TABLE_W, 70);
      ctx.fillStyle = '#6B7280';
      drawFitText(
        ctx,
        `No students found in ${classObj.name}.`,
        MARGIN_X + TABLE_W / 2,
        DATA_START_Y + 35,
        TABLE_W - 40,
        'normal',
        18,
        LATIN_FONT_STACK,
        'center'
      );
    }

    // 5. Crisp Black Grid Borders
    const renderedRows = Math.max(pageStudents.length, 0);
    const tableBottomY =
      students.length === 0 ? DATA_START_Y + 70 : DATA_START_Y + renderedRows * DATA_ROW_H;

    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.4;

    // Horizontal lines
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, TABLE_START_Y);
    ctx.lineTo(MARGIN_X + TABLE_W, TABLE_START_Y);
    // Header row 2 divider only across HW/Quizzes/Tests
    ctx.moveTo(colXs[7], TABLE_START_Y + HDR_ROW1_H);
    ctx.lineTo(MARGIN_X + TABLE_W, TABLE_START_Y + HDR_ROW1_H);
    ctx.moveTo(MARGIN_X, DATA_START_Y);
    ctx.lineTo(MARGIN_X + TABLE_W, DATA_START_Y);

    for (let r = 1; r <= renderedRows; r++) {
      const yLine = DATA_START_Y + r * DATA_ROW_H;
      ctx.moveTo(MARGIN_X, yLine);
      ctx.lineTo(MARGIN_X + TABLE_W, yLine);
    }
    if (students.length === 0) {
      ctx.moveTo(MARGIN_X, tableBottomY);
      ctx.lineTo(MARGIN_X + TABLE_W, tableBottomY);
    }
    ctx.stroke();

    // Vertical lines
    ctx.beginPath();
    for (let c = 0; c <= colWidths.length; c++) {
      const xLine = c < colWidths.length ? colXs[c] : MARGIN_X + TABLE_W;
      const isSubCol = (c > 7 && c < 13) || (c > 13 && c < 19) || (c > 19 && c < 22);
      const startY =
        students.length === 0 && c > 0 && c < colWidths.length
          ? TABLE_START_Y
          : isSubCol
          ? TABLE_START_Y + HDR_ROW1_H
          : TABLE_START_Y;
      const endY = students.length === 0 && c > 0 && c < colWidths.length ? DATA_START_Y : tableBottomY;
      ctx.moveTo(xLine, startY);
      ctx.lineTo(xLine, endY);
    }
    ctx.stroke();

    // Outer thick black table frame
    ctx.lineWidth = 2.4;
    ctx.strokeRect(MARGIN_X, TABLE_START_Y, TABLE_W, tableBottomY - TABLE_START_Y);

    if (totalPages > 1) {
      ctx.fillStyle = '#4B5563';
      drawFitText(
        ctx,
        `${classObj.name} — Quarter ${quarter} Score List (Page ${pageIdx + 1} of ${totalPages})`,
        CANVAS_W - MARGIN_X,
        CANVAS_H - 28,
        800,
        'normal',
        14,
        LATIN_FONT_STACK,
        'right'
      );
    }

    const jpegBytes = await new Promise<Uint8Array>((resolve, reject) => {
      canvas.toBlob(
        async blob => {
          if (!blob) {
            reject(new Error('Failed to render PDF page image'));
            return;
          }
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        },
        'image/jpeg',
        0.95
      );
    });

    pdfPages.push({
      jpegBytes,
      width: CANVAS_W,
      height: CANVAS_H
    });
  }

  const pdfBytes = buildPdfFromJpegPages(pdfPages);
  const blob = new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);

  const cleanClassName = classObj.name.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^Class_?/i, '');
  const filename = cleanClassName
    ? `Quarter_${quarter}_Score_List_${cleanClassName}.pdf`
    : `Quarter_${quarter}_Score_List.pdf`;

  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  font: string
): string[] {
  if (!text.trim()) return [];
  ctx.font = font;
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const clean = para.trim();
    if (!clean) {
      lines.push('');
      continue;
    }
    const words = clean.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        // Handle extremely long unbroken token safely
        if (ctx.measureText(word).width > maxWidth) {
          let slice = '';
          for (const ch of word) {
            if (ctx.measureText(slice + ch).width > maxWidth && slice) {
              lines.push(slice);
              slice = ch;
            } else {
              slice += ch;
            }
          }
          current = slice;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

const GRADE_PDF_COLORS: Record<string, { bg: string; color: string }> = {
  A: { bg: '#D1FAE5', color: '#065F46' },
  B: { bg: '#DBEAFE', color: '#1E40AF' },
  C: { bg: '#E0E7FF', color: '#3730A3' },
  D: { bg: '#FEF3C7', color: '#92400E' },
  E: { bg: '#FFEDD5', color: '#9A3412' },
  F: { bg: '#FFE4E6', color: '#9F1239' }
};

/**
 * Generates and automatically downloads an A4 Landscape PDF report for Presentation Assessment,
 * including school branding, Group & Individual subtotals, all 6 criteria, grades, performance,
 * Q&A notes, multi-page pagination, and grading scale footer.
 */
export async function exportPresentationAssessmentPdf(params: {
  students: (Student & { displayNum: number })[];
  records: PresentationRecord[];
  classObj: Class;
  quarter: Quarter;
  info?: PresentationSheetInfo;
}): Promise<void> {
  const { students, records, classObj, quarter, info } = params;

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed cleanly even if font readiness check rejects
    }
  }

  const CANVAS_W = 2338; // 200 DPI A4 Landscape
  const CANVAS_H = 1654;
  const MARGIN_X = 64;
  const TABLE_W = CANVAS_W - MARGIN_X * 2; // 2210

  const academicYear =
    info?.academicYear?.trim() || `${new Date().getFullYear() - 1}-${new Date().getFullYear()}`;
  const titleText =
    info?.title?.trim() || `Presentation Assessment - ${classObj.name} (${academicYear})`;

  const colDefs = [
    { label: 'No.', w: 58, align: 'center' as const, group: 'info' as const },
    { label: "Student's Name", w: 300, align: 'left' as const, group: 'info' as const },
    { label: 'Group', w: 92, align: 'center' as const, group: 'info' as const },
    { label: 'PPT (/25)', w: 105, align: 'center' as const, group: 'group' as const },
    { label: 'Team (/15)', w: 105, align: 'center' as const, group: 'group' as const },
    { label: 'Group (/40)', w: 118, align: 'center' as const, group: 'groupTotal' as const },
    { label: 'Dur. (/10)', w: 102, align: 'center' as const, group: 'ind' as const },
    { label: 'Skills (/20)', w: 105, align: 'center' as const, group: 'ind' as const },
    { label: 'Q&A (/20)', w: 102, align: 'center' as const, group: 'ind' as const },
    { label: 'Aud. Q (/10)', w: 108, align: 'center' as const, group: 'ind' as const },
    { label: 'Indiv. (/60)', w: 118, align: 'center' as const, group: 'indTotal' as const },
    { label: 'Total (/100)', w: 120, align: 'center' as const, group: 'finalTotal' as const },
    { label: 'Grade', w: 82, align: 'center' as const, group: 'final' as const },
    { label: 'Performance', w: 185, align: 'center' as const, group: 'final' as const },
    { label: 'Questions / Notes', w: 510, align: 'left' as const, group: 'final' as const }
  ];
  // Verify exact sum = 2210 = TABLE_W

  const recMap = new Map<string, PresentationRecord>();
  records.forEach(r => {
    if (r.classId === classObj.id && r.quarter === quarter) {
      recMap.set(r.studentId, r);
    }
  });

  // Compute summary stats across class
  let evaluatedCount = 0;
  let totalSum = 0;
  let highestScore = 0;
  students.forEach(s => {
    const r = recMap.get(s.id);
    if (hasAnyPresentationScore(r)) {
      const calc = getPresentationScores(r);
      evaluatedCount += 1;
      totalSum += calc.totalScore;
      if (calc.totalScore > highestScore) highestScore = calc.totalScore;
    }
  });
  const avgScore = evaluatedCount > 0 ? totalSum / evaluatedCount : 0;

  // Measure wrapped Q&A rows & prepare row heights
  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  const notesFont = `normal 19px ${KHMER_FONT_STACK}`;
  const notesColW = colDefs[14].w - 20;

  interface PreparedRow {
    student: Student & { displayNum: number };
    rec?: PresentationRecord;
    notesLines: string[];
    rowH: number;
  }

  const preparedRows: PreparedRow[] = students.map(student => {
    const rec = recMap.get(student.id);
    const notes = rec?.questions?.trim() || '';
    const notesLines = mCtx ? wrapCanvasText(mCtx, notes, notesColW, notesFont) : notes ? [notes] : [];
    const hasKhmer = Boolean(student.nameKhmer && student.nameKhmer.trim());
    const minTextH = hasKhmer ? 58 : 44;
    const notesH = notesLines.length > 0 ? notesLines.length * 24 + 16 : minTextH;
    return {
      student,
      rec,
      notesLines,
      rowH: Math.max(minTextH, notesH)
    };
  });

  // Split into A4 Landscape pages cleanly
  const HEADER_BLOCK_H = 188;
  const TABLE_HEADER_H = 82; // 38 super header + 44 column header
  const FOOTER_H = 74;
  const TABLE_TOP_Y = HEADER_BLOCK_H;
  const MAX_BODY_Y = CANVAS_H - FOOTER_H;

  const chunks: PreparedRow[][] = [];
  let currentChunk: PreparedRow[] = [];
  let currentY = TABLE_TOP_Y + TABLE_HEADER_H;

  for (const row of preparedRows) {
    if (currentChunk.length > 0 && currentY + row.rowH > MAX_BODY_Y) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentY = TABLE_TOP_Y + TABLE_HEADER_H;
    }
    currentChunk.push(row);
    currentY += row.rowH;
  }
  if (currentChunk.length > 0 || chunks.length === 0) {
    chunks.push(currentChunk);
  }

  const pdfPages: PdfPageImage[] = [];
  const totalPages = chunks.length;

  for (let pageIdx = 0; pageIdx < chunks.length; pageIdx++) {
    const pageRows = chunks[pageIdx];
    const canvas = document.createElement('canvas');
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to initialize canvas context for PDF export.');

    // White background
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Logo
    await drawWisLogoOnCanvas(ctx, MARGIN_X, 34, 122, 122);

    // Title & Metadata next to logo
    const titleX = MARGIN_X + 146;
    ctx.fillStyle = '#0F172A';
    drawFitText(ctx, titleText, titleX, 66, 1340, 'bold', 34, LATIN_FONT_STACK, 'left');

    ctx.fillStyle = '#475569';
    const metaLine = [
      `Class: ${classObj.name}`,
      `Quarter ${quarter}`,
      `Mode: ${info?.presentationMode === 'individual' ? 'Individual' : 'Group + Individual'}`,
      `Campus: ${info?.campus || '—'}`,
      `Academic Year: ${academicYear}`,
      `Teacher: ${info?.teacherName || '—'}`,
      `Subject: ${info?.subject || '—'}`
    ].join('   •   ');
    drawFitText(ctx, metaLine, titleX, 114, 1480, 'normal', 20, LATIN_FONT_STACK, 'left');

    // Summary Pills on Top Right
    const summaryBoxW = 540;
    const summaryBoxX = CANVAS_W - MARGIN_X - summaryBoxW;
    ctx.fillStyle = '#F8FAFC';
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.8;
    ctx.fillRect(summaryBoxX, 42, summaryBoxW, 102);
    ctx.strokeRect(summaryBoxX, 42, summaryBoxW, 102);

    ctx.fillStyle = '#334155';
    drawFitText(ctx, 'Evaluated', summaryBoxX + 90, 68, 160, 'bold', 18, LATIN_FONT_STACK, 'center');
    drawFitText(ctx, 'Class Average', summaryBoxX + 270, 68, 160, 'bold', 18, LATIN_FONT_STACK, 'center');
    drawFitText(ctx, 'Highest Score', summaryBoxX + 450, 68, 160, 'bold', 18, LATIN_FONT_STACK, 'center');

    ctx.fillStyle = '#0F172A';
    drawFitText(
      ctx,
      `${evaluatedCount} / ${students.length}`,
      summaryBoxX + 90,
      110,
      160,
      'bold',
      26,
      LATIN_FONT_STACK,
      'center'
    );
    ctx.fillStyle = '#4338CA';
    drawFitText(
      ctx,
      `${avgScore.toFixed(1)} / 100`,
      summaryBoxX + 270,
      110,
      160,
      'bold',
      26,
      LATIN_FONT_STACK,
      'center'
    );
    ctx.fillStyle = '#047857';
    drawFitText(
      ctx,
      `${formatScoreNumber(highestScore)} / 100`,
      summaryBoxX + 450,
      110,
      160,
      'bold',
      26,
      LATIN_FONT_STACK,
      'center'
    );

    // Table Super Header Band (y = TABLE_TOP_Y .. TABLE_TOP_Y + 38)
    const SUPER_H = 38;
    const SUB_H = 44;
    const infoW = colDefs[0].w + colDefs[1].w + colDefs[2].w;
    const grpW = colDefs[3].w + colDefs[4].w + colDefs[5].w;
    const indW = colDefs[6].w + colDefs[7].w + colDefs[8].w + colDefs[9].w + colDefs[10].w;
    const finW = colDefs[11].w + colDefs[12].w + colDefs[13].w + colDefs[14].w;

    const bands = [
      { label: 'STUDENT & GROUP INFO', w: infoW, bg: '#1E293B' },
      { label: 'GROUP ASSESSMENT (40 PTS)', w: grpW, bg: '#1D4ED8' },
      { label: 'INDIVIDUAL ASSESSMENT (60 PTS)', w: indW, bg: '#0F766E' },
      { label: 'FINAL EVALUATION (100 PTS)', w: finW, bg: '#4338CA' }
    ];

    let bx = MARGIN_X;
    for (const band of bands) {
      ctx.fillStyle = band.bg;
      ctx.fillRect(bx, TABLE_TOP_Y, band.w, SUPER_H);
      ctx.fillStyle = '#FFFFFF';
      drawFitText(
        ctx,
        band.label,
        bx + band.w / 2,
        TABLE_TOP_Y + SUPER_H / 2,
        band.w - 14,
        'bold',
        18,
        LATIN_FONT_STACK,
        'center'
      );
      bx += band.w;
    }

    // Table Sub-Header Row (y = TABLE_TOP_Y + SUPER_H)
    const subHeaderY = TABLE_TOP_Y + SUPER_H;
    let cx = MARGIN_X;
    for (const col of colDefs) {
      ctx.fillStyle =
        col.group === 'groupTotal'
          ? '#DBEAFE'
          : col.group === 'indTotal'
            ? '#CCFBF1'
            : col.group === 'finalTotal'
              ? '#E0E7FF'
              : '#E2E8F0';
      ctx.fillRect(cx, subHeaderY, col.w, SUB_H);

      ctx.fillStyle = '#0F172A';
      drawFitText(
        ctx,
        col.label,
        col.align === 'left' ? cx + 10 : cx + col.w / 2,
        subHeaderY + SUB_H / 2,
        col.w - 14,
        'bold',
        18,
        LATIN_FONT_STACK,
        col.align
      );
      cx += col.w;
    }

    // Body Rows
    let rowY = TABLE_TOP_Y + TABLE_HEADER_H;
    for (let rIdx = 0; rIdx < pageRows.length; rIdx++) {
      const { student, rec, notesLines, rowH } = pageRows[rIdx];
      const isGray = rIdx % 2 === 1;
      const baseBg = isGray ? '#F3F4F6' : '#FFFFFF';
      const calc = getPresentationScores(rec);
      const evaluated = hasAnyPresentationScore(rec);
      const gradeInfo = getPresentationGrade(calc.totalScore);

      let rx = MARGIN_X;
      const midY = rowY + rowH / 2;

      const drawCellBgAndValue = (
        colIdx: number,
        text: string,
        opts?: { bg?: string; color?: string; bold?: boolean; badge?: { bg: string; color: string } }
      ) => {
        const col = colDefs[colIdx];
        ctx.fillStyle = opts?.bg || baseBg;
        ctx.fillRect(rx, rowY, col.w, rowH);

        if (opts?.badge) {
          const bw = col.w - 18;
          const bh = Math.min(34, rowH - 10);
          ctx.fillStyle = opts.badge.bg;
          ctx.fillRect(rx + 9, midY - bh / 2, bw, bh);
          ctx.fillStyle = opts.badge.color;
          drawFitText(
            ctx,
            text,
            rx + col.w / 2,
            midY,
            bw - 6,
            'bold',
            20,
            LATIN_FONT_STACK,
            'center'
          );
        } else if (text !== '') {
          ctx.fillStyle = opts?.color || '#111827';
          drawFitText(
            ctx,
            text,
            col.align === 'left' ? rx + 10 : rx + col.w / 2,
            midY,
            col.w - 16,
            opts?.bold ? 'bold' : 'normal',
            20,
            LATIN_FONT_STACK,
            col.align
          );
        }
        rx += col.w;
      };

      const pptVal = clampScore(rec?.pptPresentation, CRITERION_MAX_MAP.pptPresentation);
      const tmwVal = clampScore(rec?.teamwork, CRITERION_MAX_MAP.teamwork);
      const durVal = clampScore(rec?.duration, CRITERION_MAX_MAP.duration);
      const skillVal = clampScore(rec?.presentationSkills, CRITERION_MAX_MAP.presentationSkills);
      const ansVal = clampScore(rec?.answers, CRITERION_MAX_MAP.answers);
      const audVal = clampScore(rec?.audienceQuestions, CRITERION_MAX_MAP.audienceQuestions);

      // 0: No.
      drawCellBgAndValue(0, String(student.displayNum), { color: '#475569', bold: true });

      // 1: Student's Name (English + Khmer subline if present)
      {
        const col = colDefs[1];
        ctx.fillStyle = baseBg;
        ctx.fillRect(rx, rowY, col.w, rowH);
        if (student.nameKhmer && student.nameKhmer.trim()) {
          ctx.fillStyle = '#0F172A';
          drawFitText(ctx, student.name, rx + 10, midY - 12, col.w - 18, 'bold', 20, LATIN_FONT_STACK, 'left');
          ctx.fillStyle = '#475569';
          drawFitText(
            ctx,
            student.nameKhmer.trim(),
            rx + 10,
            midY + 13,
            col.w - 18,
            'normal',
            18,
            KHMER_FONT_STACK,
            'left'
          );
        } else {
          ctx.fillStyle = '#0F172A';
          drawFitText(ctx, student.name, rx + 10, midY, col.w - 18, 'bold', 20, LATIN_FONT_STACK, 'left');
        }
        rx += col.w;
      }

      // 2: Group
      drawCellBgAndValue(2, rec?.group?.trim() || '—', { color: '#334155' });
      // 3: PPT
      drawCellBgAndValue(3, pptVal !== undefined ? formatScoreNumber(pptVal) : '—');
      // 4: Teamwork
      drawCellBgAndValue(4, tmwVal !== undefined ? formatScoreNumber(tmwVal) : '—');
      // 5: Group Subtotal
      drawCellBgAndValue(5, formatScoreNumber(calc.groupScore), {
        bg: isGray ? '#DBEAFE' : '#EFF6FF',
        color: '#1E3A8A',
        bold: true
      });
      // 6: Duration
      drawCellBgAndValue(6, durVal !== undefined ? formatScoreNumber(durVal) : '—');
      // 7: Presentation Skills
      drawCellBgAndValue(7, skillVal !== undefined ? formatScoreNumber(skillVal) : '—');
      // 8: Q&A
      drawCellBgAndValue(8, ansVal !== undefined ? formatScoreNumber(ansVal) : '—');
      // 9: Audience Q
      drawCellBgAndValue(9, audVal !== undefined ? formatScoreNumber(audVal) : '—');
      // 10: Individual Subtotal
      drawCellBgAndValue(10, formatScoreNumber(calc.individualScore), {
        bg: isGray ? '#CCFBF1' : '#F0FDFA',
        color: '#115E59',
        bold: true
      });
      // 11: Total Score
      drawCellBgAndValue(11, formatScoreNumber(calc.totalScore), {
        bg: isGray ? '#E0E7FF' : '#EEF2FF',
        color: '#312E81',
        bold: true
      });
      // 12: Grade badge
      drawCellBgAndValue(
        12,
        evaluated ? gradeInfo.grade : '—',
        evaluated
          ? { badge: GRADE_PDF_COLORS[gradeInfo.grade] || { bg: '#E2E8F0', color: '#0F172A' } }
          : { color: '#94A3B8' }
      );
      // 13: Performance
      drawCellBgAndValue(13, evaluated ? gradeInfo.performance : '—', {
        color: evaluated ? '#1E293B' : '#94A3B8',
        bold: evaluated
      });

      // 14: Questions / Notes (multi-line wrapped)
      {
        const col = colDefs[14];
        ctx.fillStyle = baseBg;
        ctx.fillRect(rx, rowY, col.w, rowH);
        if (notesLines.length > 0) {
          ctx.fillStyle = '#334155';
          ctx.font = notesFont;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const blockH = notesLines.length * 24;
          const startLineY = rowY + (rowH - blockH) / 2 + 12;
          notesLines.forEach((line, lIdx) => {
            ctx.fillText(line, rx + 10, startLineY + lIdx * 24, col.w - 18);
          });
        } else {
          ctx.fillStyle = '#94A3B8';
          drawFitText(ctx, '—', rx + 10, midY, col.w - 18, 'normal', 19, LATIN_FONT_STACK, 'left');
        }
        rx += col.w;
      }

      rowY += rowH;
    }

    // Crisp Grid Lines
    const tableBottomY = rowY;
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1.2;

    // Horizontal lines
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, TABLE_TOP_Y);
    ctx.lineTo(MARGIN_X + TABLE_W, TABLE_TOP_Y);
    ctx.moveTo(MARGIN_X, subHeaderY);
    ctx.lineTo(MARGIN_X + TABLE_W, subHeaderY);
    ctx.moveTo(MARGIN_X, TABLE_TOP_Y + TABLE_HEADER_H);
    ctx.lineTo(MARGIN_X + TABLE_W, TABLE_TOP_Y + TABLE_HEADER_H);

    let lineY = TABLE_TOP_Y + TABLE_HEADER_H;
    for (const row of pageRows) {
      lineY += row.rowH;
      ctx.moveTo(MARGIN_X, lineY);
      ctx.lineTo(MARGIN_X + TABLE_W, lineY);
    }
    ctx.stroke();

    // Vertical lines
    ctx.beginPath();
    let vx = MARGIN_X;
    for (let cIdx = 0; cIdx < colDefs.length; cIdx++) {
      const startY =
        cIdx === 0 || cIdx === 3 || cIdx === 6 || cIdx === 11 ? TABLE_TOP_Y : subHeaderY;
      ctx.moveTo(vx, startY);
      ctx.lineTo(vx, tableBottomY);
      vx += colDefs[cIdx].w;
    }
    ctx.moveTo(MARGIN_X + TABLE_W, TABLE_TOP_Y);
    ctx.lineTo(MARGIN_X + TABLE_W, tableBottomY);
    ctx.stroke();

    // Outer table border
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2.2;
    ctx.strokeRect(MARGIN_X, TABLE_TOP_Y, TABLE_W, tableBottomY - TABLE_TOP_Y);

    // Footer: Grading Scale Legend & Page Number
    const footerY = CANVAS_H - 36;
    const scaleSummary = PRESENTATION_GRADE_SCALE.map(
      b => `${b.grade} (${b.min}–${b.max}: ${b.performance})`
    ).join('   |   ');
    ctx.fillStyle = '#475569';
    drawFitText(
      ctx,
      `Grading Scale: ${scaleSummary}`,
      MARGIN_X,
      footerY,
      1720,
      'normal',
      17,
      LATIN_FONT_STACK,
      'left'
    );
    drawFitText(
      ctx,
      `${classObj.name} — Q${quarter} Presentation Assessment (Page ${pageIdx + 1} of ${totalPages})`,
      CANVAS_W - MARGIN_X,
      footerY,
      540,
      'bold',
      17,
      LATIN_FONT_STACK,
      'right'
    );

    const jpegBytes = await new Promise<Uint8Array>((resolve, reject) => {
      canvas.toBlob(
        async blob => {
          if (!blob) {
            reject(new Error('Failed to render Presentation PDF page'));
            return;
          }
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        },
        'image/jpeg',
        0.95
      );
    });

    pdfPages.push({
      jpegBytes,
      width: CANVAS_W,
      height: CANVAS_H
    });
  }

  const pdfBytes = buildPdfFromJpegPages(pdfPages);
  const blob = new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);

  const cleanClassName = classObj.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${cleanClassName}_Q${quarter}_Presentation_Assessment.pdf`;

  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}
