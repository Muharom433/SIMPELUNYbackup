import React, { useState, useEffect, useMemo } from 'react';
import {
    ClipboardCheck, BarChart3, FileText, Search, CheckCircle, XCircle,
    AlertCircle, User, Clock, Download, RefreshCw, ChevronLeft, ChevronRight,
    Eye, X, Building, Loader2, FileSpreadsheet, Users, TrendingUp, PieChart, Trash2, ChevronDown, ChevronUp,
    BookOpen, GraduationCap, Settings, Calendar, DollarSign, Plus, Save, CalendarOff, SlidersHorizontal, UserPlus, Pencil,
    AlertTriangle
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { withRetry, deduplicatedFetch, AbortManager, appCache } from '../lib/queryUtils';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../contexts/LanguageContext';
import { format, startOfMonth, endOfMonth } from 'date-fns';
import { id as localeId } from 'date-fns/locale';
import toast from 'react-hot-toast';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, PieChart as RechartsPie, Pie, LineChart, Line } from 'recharts';
import jsPDF from 'jspdf';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import QRCode from 'qrcode';

// Interface for attendance details (from lecturer_attendance_details table)
interface AttendanceDetail {
    id: string;
    attendance_id: string;
    activity_type: 'mengajar' | 'sidang' | 'lainnya';
    // Lecture fields
    course_name?: string;
    course_code?: string;
    study_program_name?: string;
    class_group?: string;
    semester?: string;
    // Session fields
    session_schedule_id?: string;
    student_name?: string;
    student_nim?: string;
    session_type?: string;
    role_in_session?: string;
    // Common fields
    scheduled_date?: string;
    start_time?: string;
    end_time?: string;
    room_name?: string;
}

interface AttendanceRecord {
    id: string;
    lecturer_user_id: string;
    lecturer_name: string;
    attendance_date: string;
    attendance_time: string;
    photo_capture?: string;
    purpose: string;
    purpose_description?: string;
    schedule_type?: string;
    schedule_id?: string;
    verification_status: 'pending' | 'verified' | 'rejected';
    verified_by?: string;
    verified_at?: string;
    verified_notes?: string;
    is_included_in_recap: boolean;
    study_program_id?: string;
    study_program?: { id: string; name: string } | null;
    created_at: string;
    // Extended: attendance details
    details?: AttendanceDetail[];
    // Homebase status from user
    is_homebase?: boolean;
    scanned_room_id?: string | null;
    scanned_room?: {
        id: string;
        name: string;
        building?: { id: string; name: string; campus_id: string | null } | null;
    } | null;
    additional_notes?: string; // Optional additional notes from lecturer
}

interface StudyProgram {
    id: string;
    name: string;
    code: string;
}

interface AttendanceStats {
    total: number;
    verified: number;
    pending: number;
    rejected: number;
    byPurpose: { name: string; value: number; color: string }[];
    byStudyProgram: { name: string; count: number; totalLecturers: number; avgPerDay: number; intensityPct: number; daysInRange: number; lecturers: { name: string; count: number }[] }[];
    byLecturer: { name: string; count: number }[];
}

// Attendance Settings Interfaces
interface WeekSetting {
    id?: string;
    month: number;
    year: number;
    week_number: number;
    start_date: string;
    end_date: string;
    is_active: boolean;
}

interface SpecialDate {
    id?: string;
    date: string;
    reason: string;
    month: number;
    year: number;
}

interface PaymentRate {
    id?: string;
    lecturer_type: 'HBV' | 'NHBV';
    rate: number;
    effective_month: number;
    effective_year: number;
}

interface LectureSchedule {
    id: string;
    lecturer: string;
    lecturer_user_id: string | null;  // Added for accurate matching
    day: string;
    course_name: string;
    course_code: string;
    subject_study: string;
}

// Interface for matching room booking (Fase 2)
export interface MatchingBooking {
    id: string;
    room_id: string;
    start_time: string;
    end_time: string;
    purpose: string;
    status: string;
    notes?: string | null;
    sks?: number | null;
    class_type?: string | null;
    course_name?: string | null;
    course_code?: string | null;
    class_group?: string | null;
    lecturer_name?: string | null;
    lecture_schedule_id?: string | null;
    room?: {
        id: string;
        name: string;
        code?: string | null;
    } | null;
    user_info?: {
        full_name?: string;
        identity_number?: string;
        phone_number?: string;
        study_program_id?: string;
    } | null;
    user?: {
        id: string;
        full_name: string;
        identity_number?: string;
        phone_number?: string;
        email?: string;
    } | null;
}

// Hasil analisis pencocokan peminjaman ruangan dengan presensi dosen (Fase 2)
export interface BookingMatchResult {
    isTimeMatch: boolean;        // Scan presensi / jadwal kegiatan masuk dalam rentang waktu booking (toleransi ±30 menit)
    isCourseMatch: boolean;      // Matkul atau dosen tercatat di peminjaman
    isContinuingClass: boolean;  // Terdeteksi multi-kegiatan / kelas berkelanjutan
    bookingStartWIB: string;     // Jam mulai lokal WIB (HH:mm)
    bookingEndWIB: string;       // Jam selesai lokal WIB (HH:mm)
    matchQuality: 'perfect' | 'time_only' | 'course_only' | 'unrelated';
}

// Format timestamp ISO UTC ke string waktu WIB HH:mm
export const formatWIBTime = (isoString?: string | null): string => {
    if (!isoString) return '--:--';
    try {
        const d = new Date(isoString);
        return format(d, 'HH:mm');
    } catch {
        return '--:--';
    }
};

// Helper chunking array untuk mencegah batasan URL parameter & optimasi batch query PostgREST (Fase 5)
export function chunkArray<T>(arr: T[], size: number = 50): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
        chunks.push(arr.slice(i, i + size));
    }
    return chunks;
}

// Normalisasi penulisan rombel / kelas (misal: "Rombel E", "Kelas E", "E" -> "e")
export const normalizeRombel = (str?: string | null): string => {
    if (!str) return '';
    return str
        .toLowerCase()
        .replace(/rombel/gi, '')
        .replace(/kelas/gi, '')
        .replace(/class/gi, '')
        .replace(/[^a-z0-9]/g, '')
        .trim();
};

// Normalisasi nama dosen (hapus gelar dan karakter spesial)
export const cleanLecturerName = (name: string): string =>
    (name || '')
        .toLowerCase()
        .replace(/\b(dr|prof|ir|drs|dra|m\.pd|s\.pd|s\.e|m\.m|m\.kom|s\.kom|m\.sc|ph\.d|m\.t|s\.t|m\.hum|s\.sos|m\.a|m\.si|s\.si|s\.h|m\.h|b\.a|m\.phil)\b\.?/gi, '')
        .replace(/[^a-z0-9]/g, ' ')
        .trim();

// Pengecekan kesesuaian nama dosen
export const isLecturerMatching = (lecturerA?: string | null, lecturerB?: string | null): boolean => {
    const cleanA = cleanLecturerName(lecturerA || '');
    const cleanB = cleanLecturerName(lecturerB || '');
    if (!cleanA || !cleanB) return true;
    if (cleanA === cleanB || cleanA.includes(cleanB) || cleanB.includes(cleanA)) return true;
    const wordsA = cleanA.split(' ').filter(w => w.length > 2);
    return wordsA.some(w => cleanB.includes(w));
};

export interface DetailMatchEvaluation {
    isMatched: boolean;
    isCourseMatch: boolean;
    isRombelMatch: boolean;
    isTimeMatch: boolean;
    isLecturerMatch: boolean;
    matchScore: number;
    bookingStartWIB: string;
    bookingEndWIB: string;
}

// Evaluasi kecocokan antara satu sesi jadwal (detail) dengan satu data booking
export const evaluateDetailWithBooking = (
    detail: AttendanceDetail,
    booking: MatchingBooking,
    record: AttendanceRecord
): DetailMatchEvaluation => {
    const bookingStartWIB = formatWIBTime(booking.start_time);
    const bookingEndWIB = formatWIBTime(booking.end_time);

    // 1. Cek Dosen
    const cleanRecordLecturer = cleanLecturerName(record.lecturer_name || '');
    const cleanBookingLecturer = cleanLecturerName(booking.lecturer_name || '');
    const isLecturerMatch = !cleanBookingLecturer || isLecturerMatching(cleanRecordLecturer, cleanBookingLecturer);

    if (!isLecturerMatch) {
        return {
            isMatched: false,
            isCourseMatch: false,
            isRombelMatch: false,
            isTimeMatch: false,
            isLecturerMatch: false,
            matchScore: 0,
            bookingStartWIB,
            bookingEndWIB
        };
    }

    // 2. Cek Rombel
    const normBookingRombel = normalizeRombel(booking.class_group);
    const normDetailRombel = normalizeRombel(detail.class_group);

    // Ekstrak rombel dari booking purpose/notes jika booking.class_group kosong
    let extractedBookingRombel = normBookingRombel;
    if (!extractedBookingRombel) {
        const textToSearch = `${booking.purpose || ''} ${booking.notes || ''}`;
        const match = textToSearch.match(/(?:rombel|kelas)\s*([a-z0-9]+)/i);
        if (match) {
            extractedBookingRombel = normalizeRombel(match[1]);
        }
    }

    let isRombelMatch = false;
    let isRombelConflict = false;
    if (extractedBookingRombel && normDetailRombel) {
        if (extractedBookingRombel === normDetailRombel) {
            isRombelMatch = true;
        } else {
            isRombelConflict = true;
        }
    } else if (!extractedBookingRombel && !normDetailRombel) {
        isRombelMatch = true;
    }

    // Jika kedua belah pihak punya data rombel dan bertentangan (misal: E vs I), maka DILARANG cocok!
    if (isRombelConflict) {
        return {
            isMatched: false,
            isCourseMatch: false,
            isRombelMatch: false,
            isTimeMatch: false,
            isLecturerMatch: true,
            matchScore: 0,
            bookingStartWIB,
            bookingEndWIB
        };
    }

    // 3. Cek Matkul
    const bookingCourse = (booking.course_name || '').toLowerCase().trim();
    const bookingPurpose = (booking.purpose || '').toLowerCase().trim();
    const bookingNotes = (booking.notes || '').toLowerCase().trim();
    const detailCourse = (detail.course_name || '').toLowerCase().trim();

    let isCourseMatch = false;
    let isCourseConflict = false;
    if (detailCourse) {
        if (
            (bookingCourse && (bookingCourse.includes(detailCourse) || detailCourse.includes(bookingCourse))) ||
            bookingPurpose.includes(detailCourse) ||
            bookingNotes.includes(detailCourse)
        ) {
            isCourseMatch = true;
        } else if (bookingCourse && bookingCourse.length > 3) {
            // Jika booking menentukan nama matkul spesifik dan beda dari detail
            isCourseConflict = true;
        }
    }

    // Jika booking punya nama matkul spesifik dan bertentangan dengan detail, DILARANG cocok!
    if (isCourseConflict) {
        return {
            isMatched: false,
            isCourseMatch: false,
            isRombelMatch,
            isTimeMatch: false,
            isLecturerMatch: true,
            matchScore: 0,
            bookingStartWIB,
            bookingEndWIB
        };
    }

    // 4. Cek Waktu (Slot detail vs booking)
    let isTimeMatch = false;
    if (detail.start_time && detail.end_time && record.attendance_date) {
        const sMs = new Date(`${record.attendance_date}T${detail.start_time.substring(0, 5)}:00+07:00`).getTime();
        const eMs = new Date(`${record.attendance_date}T${detail.end_time.substring(0, 5)}:00+07:00`).getTime();
        const bStartMs = new Date(booking.start_time).getTime();
        const bEndMs = new Date(booking.end_time).getTime();

        if (!isNaN(sMs) && !isNaN(eMs) && !isNaN(bStartMs) && !isNaN(bEndMs)) {
            const overlapStart = Math.max(sMs, bStartMs);
            const overlapEnd = Math.min(eMs, bEndMs);
            const overlapMs = overlapEnd - overlapStart;

            const startDiffMin = Math.abs(sMs - bStartMs) / 60000;
            const endDiffMin = Math.abs(eMs - bEndMs) / 60000;

            // Beririsan nyata minimal 15 menit ATAU waktu mulai & selesai selisih <= 30 menit
            if (overlapMs >= 15 * 60 * 1000 || (startDiffMin <= 30 && endDiffMin <= 30)) {
                isTimeMatch = true;
            }
        }
    }

    // 5. Hitung Skor & Kelayakan
    // Untuk dianggap cocok:
    // - Dosen cocok
    // - Rombel tidak boleh konflik
    // - Matkul tidak boleh konflik
    // - Minimal salah satu dari: (Course Cocok) ATAU (Rombel Cocok + Waktu Cocok)
    let score = 0;
    if (isCourseMatch && isRombelMatch && isTimeMatch) score = 10;
    else if (isCourseMatch && isRombelMatch) score = 8;
    else if (isCourseMatch && isTimeMatch) score = 7;
    else if (isRombelMatch && isTimeMatch) score = 6;
    else if (isCourseMatch) score = 5;
    else if (isTimeMatch && !bookingCourse && isRombelMatch) score = 4;

    const isMatched = score >= 5;

    return {
        isMatched,
        isCourseMatch,
        isRombelMatch,
        isTimeMatch,
        isLecturerMatch,
        matchScore: score,
        bookingStartWIB,
        bookingEndWIB
    };
};

export interface PairedDetailBooking {
    detail: AttendanceDetail;
    booking: MatchingBooking;
    evaluation: DetailMatchEvaluation;
}

// Algoritma greedy pairing 1-ke-1 (1 booking mahasiswa hanya bisa diklaim oleh 1 detail jadwal terbaik)
export const pairDetailsWithBookings = (
    details: AttendanceDetail[],
    bookings: MatchingBooking[],
    record: AttendanceRecord
): Map<string, PairedDetailBooking> => {
    const validBookings = bookings.filter(b => b.status === 'borrowed' || b.status === 'completed');
    const result = new Map<string, PairedDetailBooking>();

    if (details.length === 0 || validBookings.length === 0) {
        return result;
    }

    const candidates: {
        detail: AttendanceDetail;
        booking: MatchingBooking;
        evaluation: DetailMatchEvaluation;
    }[] = [];

    for (const det of details) {
        for (const b of validBookings) {
            const ev = evaluateDetailWithBooking(det, b, record);
            if (ev.isMatched) {
                candidates.push({ detail: det, booking: b, evaluation: ev });
            }
        }
    }

    // Urutkan kandidat dari skor tertinggi (prioritaskan yang perfect match)
    candidates.sort((a, b) => b.evaluation.matchScore - a.evaluation.matchScore);

    const assignedDetailKeys = new Set<string>();
    const assignedBookingIds = new Set<string>();

    for (const cand of candidates) {
        const detailKey = cand.detail.id || `${cand.detail.course_name}_${cand.detail.start_time}`;
        if (!assignedDetailKeys.has(detailKey) && !assignedBookingIds.has(cand.booking.id)) {
            result.set(detailKey, {
                detail: cand.detail,
                booking: cand.booking,
                evaluation: cand.evaluation
            });
            assignedDetailKeys.add(detailKey);
            assignedBookingIds.add(cand.booking.id);
        }
    }

    return result;
};

// Logika backward-compatible untuk checkBookingMatch
export const checkBookingMatch = (
    booking: MatchingBooking,
    record: AttendanceRecord,
    details: AttendanceDetail[] = []
): BookingMatchResult => {
    const bookingStartWIB = formatWIBTime(booking.start_time);
    const bookingEndWIB = formatWIBTime(booking.end_time);

    if (details.length === 0) {
        const cleanBookingLecturer = cleanLecturerName(booking.lecturer_name || '');
        const cleanRecordLecturer = cleanLecturerName(record.lecturer_name || '');
        const isLecturerMatch = cleanBookingLecturer && cleanRecordLecturer && isLecturerMatching(cleanRecordLecturer, cleanBookingLecturer);
        return {
            isTimeMatch: false,
            isCourseMatch: !!isLecturerMatch,
            isContinuingClass: false,
            bookingStartWIB,
            bookingEndWIB,
            matchQuality: isLecturerMatch ? 'course_only' : 'unrelated'
        };
    }

    // Evaluasi terhadap detail yang diberikan
    let bestEval: DetailMatchEvaluation | null = null;
    for (const d of details) {
        const ev = evaluateDetailWithBooking(d, booking, record);
        if (!bestEval || ev.matchScore > bestEval.matchScore) {
            bestEval = ev;
        }
    }

    const isCourseMatch = bestEval?.isCourseMatch || false;
    const isTimeMatch = bestEval?.isTimeMatch || false;
    let matchQuality: 'perfect' | 'time_only' | 'course_only' | 'unrelated' = 'unrelated';

    if (bestEval?.matchScore && bestEval.matchScore >= 8) {
        matchQuality = 'perfect';
    } else if (isCourseMatch) {
        matchQuality = 'course_only';
    } else if (isTimeMatch) {
        matchQuality = 'time_only';
    }

    return {
        isTimeMatch,
        isCourseMatch,
        isContinuingClass: details.length > 1,
        bookingStartWIB,
        bookingEndWIB,
        matchQuality
    };
};

// Interface hasil analisis indikator otomatis (Fase 3)
export interface VerificationIndicator {
    type: 'green' | 'yellow' | 'blue' | 'orange';
    badgeLabel: string;
    badgeBg: string;
    badgeText: string;
    badgeBorder: string;
    cardBg: string;
    cardBorder: string;
    iconColor: string;
    title: string;
    description: string;
}

// Logika indikator otomatis presensi (Fase 3: Hijau, Kuning, Biru, Oranye)
// CATATAN: Indikator HIJAU HANYA dihasilkan jika status peminjaman adalah 'borrowed' atau 'completed'.
export const computeVerificationIndicator = (
    record: AttendanceRecord,
    details: AttendanceDetail[] = [],
    matchingBookings: MatchingBooking[] = []
): VerificationIndicator => {
    // 1. HANYA booking dengan status 'borrowed' atau 'completed' yang sah untuk memicu warna HIJAU
    const validBookings = matchingBookings.filter(
        b => b.status === 'borrowed' || b.status === 'completed'
    );

    const pairedMap = pairDetailsWithBookings(details, validBookings, record);
    const matchedCount = pairedMap.size;
    const totalCount = details.length;

    // ─────────────────────────────────────────────────────────────────
    // HIJAU: SEMUA SESI COCOK DENGAN PEMINJAMAN (Atau 1 sesi tunggal cocok)
    // ─────────────────────────────────────────────────────────────────
    if (matchedCount > 0 && matchedCount === totalCount) {
        const firstMatch = Array.from(pairedMap.values())[0];
        const borrower = firstMatch.booking.user_info?.full_name || firstMatch.booking.user?.full_name || 'Mahasiswa';
        const roomName = firstMatch.booking.room?.name || firstMatch.booking.room?.code;
        const roomText = roomName ? ` di ruang ${roomName}` : '';
        const multiLabel = totalCount > 1 ? ` (${totalCount} sesi)` : '';
        return {
            type: 'green',
            badgeLabel: 'Cocok Penuh',
            badgeBg: 'bg-emerald-100',
            badgeText: 'text-emerald-800',
            badgeBorder: 'border-emerald-300',
            cardBg: 'bg-gradient-to-r from-emerald-50/90 to-teal-50/90',
            cardBorder: 'border-emerald-200',
            iconColor: 'text-emerald-600',
            title: `Peminjaman Ruangan & Waktu Sesuai${multiLabel}`,
            description: totalCount > 1
                ? `Semua ${totalCount} sesi perkuliahan dan dosen terkonfirmasi dengan peminjaman ruangan mahasiswa${roomText}.`
                : `Matkul, jam, dan dosen cocok dengan peminjaman ruangan${roomText} oleh ${borrower} (${formatWIBTime(firstMatch.booking.start_time)} - ${formatWIBTime(firstMatch.booking.end_time)} WIB).`
        };
    }

    // ─────────────────────────────────────────────────────────────────
    // HIJAU: SEBAGIAN SESI COCOK (Misal: 1 dari 3 sesi cocok)
    // ─────────────────────────────────────────────────────────────────
    if (matchedCount > 0 && matchedCount < totalCount) {
        const matchesArray = Array.from(pairedMap.values());
        const firstMatch = matchesArray[0];
        const borrower = firstMatch.booking.user_info?.full_name || firstMatch.booking.user?.full_name || 'Mahasiswa';
        const matchedCourseName = firstMatch.detail.course_name || 'Jadwal Kuliah';
        const roomName = firstMatch.booking.room?.name || firstMatch.booking.room?.code;
        const roomText = roomName ? ` di ruang ${roomName}` : '';
        const bookingTime = `${formatWIBTime(firstMatch.booking.start_time)} - ${formatWIBTime(firstMatch.booking.end_time)} WIB`;

        return {
            type: 'green',
            badgeLabel: `${matchedCount} dari ${totalCount} Sesi Cocok`,
            badgeBg: 'bg-emerald-100',
            badgeText: 'text-emerald-800',
            badgeBorder: 'border-emerald-300',
            cardBg: 'bg-gradient-to-r from-emerald-50/90 to-teal-50/90',
            cardBorder: 'border-emerald-200',
            iconColor: 'text-emerald-600',
            title: `Peminjaman Ruangan Sesuai (${matchedCount} dari ${totalCount} Sesi)`,
            description: `Sesi "${matchedCourseName}" (${bookingTime})${roomText} cocok dengan peminjaman oleh ${borrower}. Sesi lainnya berstatus perkuliahan reguler.`
        };
    }

    // Fallback jika tidak ada detail tapi ada booking dosen di ruangan/jam yang sama
    if (totalCount === 0 && validBookings.length > 0) {
        const firstBooking = validBookings[0];
        const borrower = firstBooking.user_info?.full_name || firstBooking.user?.full_name || 'Mahasiswa';
        return {
            type: 'green',
            badgeLabel: 'Peminjaman Cocok',
            badgeBg: 'bg-emerald-100',
            badgeText: 'text-emerald-800',
            badgeBorder: 'border-emerald-300',
            cardBg: 'bg-gradient-to-r from-emerald-50/90 to-teal-50/90',
            cardBorder: 'border-emerald-200',
            iconColor: 'text-emerald-600',
            title: 'Peminjaman Ruangan Terdeteksi',
            description: `Ditemukan peminjaman ruangan oleh ${borrower} (${formatWIBTime(firstBooking.start_time)} - ${formatWIBTime(firstBooking.end_time)} WIB).`
        };
    }

    // ─────────────────────────────────────────────────────────────────
    // BIRU: Jadwal Reguler (ada schedule_id atau schedule_type atau details)
    // ─────────────────────────────────────────────────────────────────
    const isRegular = record.schedule_type === 'lecture' || record.schedule_type === 'session' || Boolean(record.schedule_id) || record.purpose === 'sidang' || totalCount > 0;
    if (isRegular) {
        return {
            type: 'blue',
            badgeLabel: 'Jadwal Reguler',
            badgeBg: 'bg-blue-100',
            badgeText: 'text-blue-800',
            badgeBorder: 'border-blue-300',
            cardBg: 'bg-gradient-to-r from-blue-50/90 to-indigo-50/90',
            cardBorder: 'border-blue-200',
            iconColor: 'text-blue-600',
            title: 'Jadwal Perkuliahan / Sidang Reguler',
            description: 'Kegiatan ini terdaftar dalam jadwal perkuliahan atau sidang resmi kalender akademik kampus tanpa peminjaman ruangan khusus.'
        };
    }

    // ORANYE: Di luar jadwal & belum ada booking ruangan
    return {
        type: 'orange',
        badgeLabel: 'Perlu Konfirmasi',
        badgeBg: 'bg-orange-100',
        badgeText: 'text-orange-800',
        badgeBorder: 'border-orange-300',
        cardBg: 'bg-gradient-to-r from-orange-50/90 to-amber-50/90',
        cardBorder: 'border-orange-200',
        iconColor: 'text-orange-600',
        title: 'Di Luar Jadwal / Belum Ada Peminjaman',
        description: 'Belum ditemukan data peminjaman ruangan mahasiswa yang aktif untuk jam ini. Periksa alasan di catatan dosen dan foto selfie sebelum verifikasi.'
    };
};

const FinanceAttendance: React.FC = () => {
    const { profile } = useAuth();
    const { getText } = useLanguage();

    const [activeTab, setActiveTab] = useState<'verification' | 'recap' | 'reports'>('verification');
    const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
    const [studyPrograms, setStudyPrograms] = useState<StudyProgram[]>([]);
    const [loading, setLoading] = useState(true);
    const [stats, setStats] = useState<AttendanceStats | null>(null);

    // Filters
    const [dateRange, setDateRange] = useState({
        start: format(startOfMonth(new Date()), 'yyyy-MM-dd'),
        end: format(endOfMonth(new Date()), 'yyyy-MM-dd')
    });
    const [studyProgramFilter, setStudyProgramFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'verified' | 'rejected'>('pending');
    const [searchTerm, setSearchTerm] = useState('');
    const [campuses, setCampuses] = useState<{ id: string; name: string }[]>([]);
    const [campusFilter, setCampusFilter] = useState('all');

    // Pagination
    const [currentPage, setCurrentPage] = useState(1);
    const rowsPerPage = 10;
    const [totalCount, setTotalCount] = useState(0); // eslint-disable-line @typescript-eslint/no-unused-vars

    // Modal states
    const [selectedRecord, setSelectedRecord] = useState<AttendanceRecord | null>(null);
    const [selectedRecordDetails, setSelectedRecordDetails] = useState<AttendanceDetail[]>([]);
    const [loadingDetails, setLoadingDetails] = useState(false);
    const [loadingPhoto, setLoadingPhoto] = useState(false); // Lazy load photo state
    const [showImageModal, setShowImageModal] = useState(false);
    const [verificationNotes, setVerificationNotes] = useState('');
    const [processing, setProcessing] = useState(false);

    // Matching Room Bookings state (Fase 2)
    const [matchingBookings, setMatchingBookings] = useState<MatchingBooking[]>([]);
    const [loadingBookings, setLoadingBookings] = useState(false);

    // Expanded study programs for reports
    const [expandedPrograms, setExpandedPrograms] = useState<Set<string>>(new Set());

    // Recap chart filter
    const [recapSelectedProdi, setRecapSelectedProdi] = useState<string>('');
    const [allLecturers, setAllLecturers] = useState<{ id: string; full_name: string; study_program_id: string | null; is_homebase?: boolean }[]>([]);

    // Attendance Settings States
    const [showSettingsModal, setShowSettingsModal] = useState(false);
    const [settingsTab, setSettingsTab] = useState<'weeks' | 'holidays' | 'rates' | 'limits'>('weeks');
    const [weekSettings, setWeekSettings] = useState<WeekSetting[]>([]);
    const [specialDates, setSpecialDates] = useState<SpecialDate[]>([]);
    const [paymentRates, setPaymentRates] = useState<PaymentRate[]>([]);
    const [lectureSchedules, setLectureSchedules] = useState<LectureSchedule[]>([]);
    const [settingsMonth, setSettingsMonth] = useState(new Date().getMonth() + 1);
    const [settingsYear, setSettingsYear] = useState(new Date().getFullYear());
    const [savingSettings, setSavingSettings] = useState(false);

    // New Special Date form
    const [newSpecialDate, setNewSpecialDate] = useState({ date: '', reason: '' });

    // LPJ Date Selection - for single day LPJ report
    const [lpjDate, setLpjDate] = useState(format(new Date(), 'yyyy-MM-dd'));

    // New Week Setting form
    const [newWeekSetting, setNewWeekSetting] = useState<WeekSetting>({
        month: new Date().getMonth() + 1,
        year: new Date().getFullYear(),
        week_number: 1,
        start_date: '',
        end_date: '',
        is_active: true
    });

    // Global settings for disable attendance
    const [globalSettings, setGlobalSettings] = useState<{
        is_attendance_disabled: boolean;
        disabled_from_date: string | null;
        disabled_message: string;
        max_weekly_attendance_hbv: number;
        max_weekly_attendance_nhbv: number;
    }>({
        is_attendance_disabled: false,
        disabled_from_date: null,
        disabled_message: 'Presensi transport sedang ditutup',
        max_weekly_attendance_hbv: 3,
        max_weekly_attendance_nhbv: 2
    });

    // Manual Attendance Modal
    const [showManualAttendanceModal, setShowManualAttendanceModal] = useState(false);
    const [manualAttendance, setManualAttendance] = useState({
        lecturer_user_id: '',
        attendance_date: format(new Date(), 'yyyy-MM-dd'),
        attendance_time: format(new Date(), 'HH:mm'),
        purpose: 'mengajar' as 'mengajar' | 'sidang' | 'lainnya',
        purpose_description: '',
        additional_notes: ''
    });
    const [savingManualAttendance, setSavingManualAttendance] = useState(false);
    const [lecturerSearchTerm, setLecturerSearchTerm] = useState('');
    const [showLecturerDropdown, setShowLecturerDropdown] = useState(false);
    const lecturerDropdownRef = React.useRef<HTMLDivElement>(null);

    // Edit Attendance Modal
    const [showEditAttendanceModal, setShowEditAttendanceModal] = useState(false);
    const [editingRecord, setEditingRecord] = useState<AttendanceRecord | null>(null);
    const [editLecturerSearchTerm, setEditLecturerSearchTerm] = useState('');
    const [showEditLecturerDropdown, setShowEditLecturerDropdown] = useState(false);
    const [editSelectedLecturerId, setEditSelectedLecturerId] = useState('');
    const [savingEditAttendance, setSavingEditAttendance] = useState(false);
    const editLecturerDropdownRef = React.useRef<HTMLDivElement>(null);
    // AbortManager: cancel stale requests saat filter berubah sebelum response tiba
    const abortManager = React.useRef(new AbortManager()).current;

    // Close dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (lecturerDropdownRef.current && !lecturerDropdownRef.current.contains(e.target as Node)) {
                setShowLecturerDropdown(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Close edit lecturer dropdown when clicking outside
    useEffect(() => {
        const handleClickOutsideEdit = (e: MouseEvent) => {
            if (editLecturerDropdownRef.current && !editLecturerDropdownRef.current.contains(e.target as Node)) {
                setShowEditLecturerDropdown(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutsideEdit);
        return () => document.removeEventListener('mousedown', handleClickOutsideEdit);
    }, []);


    // Fetch data on mount and filter changes
    useEffect(() => {
        fetchAttendanceRecords();
        fetchStudyPrograms();
        fetchAllLecturers();
        fetchLectureSchedules();
        fetchWeekSettings();
        fetchPaymentRates();
        fetchCampuses();
    }, [dateRange, studyProgramFilter, statusFilter, campusFilter]);

    const fetchCampuses = async () => {
        try {
            const { data, error } = await supabase
                .from('campus')
                .select('id, name')
                .order('name');

            if (error) throw error;
            setCampuses(data || []);
        } catch (error) {
        }
    };

    useEffect(() => {
        if (attendanceRecords.length > 0) {
            calculateStats();
        }
    }, [attendanceRecords, allLecturers, studyPrograms, dateRange]);

    const fetchStudyPrograms = async () => {
        // Cek cache dulu (TTL 10 menit) — list prodi jarang berubah
        const cached = appCache.get<StudyProgram[]>('study_programs_visible');
        if (cached) { setStudyPrograms(cached); return; }
        try {
            const { data, error } = await withRetry(() =>
                supabase.from('study_programs').select('id, name, code, status').neq('status', 'hide').order('name')
            );
            if (error) throw error;
            appCache.set('study_programs_visible', data || [], 10 * 60 * 1000); // cache 10 menit
            setStudyPrograms(data || []);
        } catch (error) {
        }
    };

    const fetchAttendanceRecords = async () => {
        // Cancel request sebelumnya jika ada (cegah race condition)
        abortManager.abort('fetchAttendance');

        try {
            setLoading(true);

            // ─── PAGINATION: Supabase default limit = 1000 baris.
            // Tanpa pagination, data awal bulan (tgl 1-8) bisa terpotong jika total > 1000
            // karena sort descending mengambil terbaru dulu.
            // Solusi: loop range() sampai semua data habis dengan safety guard (Fase 5).
            const PAGE_SIZE = 1000;
            const MAX_PAGES = 50; // Safety guard: maksimal 50,000 baris untuk cegah infinite loop
            let allData: any[] = [];
            let page = 0;
            let hasMore = true;

            while (hasMore && page < MAX_PAGES) {
                const from = page * PAGE_SIZE;
                const to = from + PAGE_SIZE - 1;

                let query = supabase
                    .from('lecturer_attendance')
                    .select(`
                        id,
                        lecturer_user_id,
                        lecturer_name,
                        attendance_date,
                        attendance_time,
                        purpose,
                        purpose_description,
                        schedule_type,
                        schedule_id,
                        verification_status,
                        verified_by,
                        verified_at,
                        verified_notes,
                        is_included_in_recap,
                        study_program_id,
                        scanned_room_id,
                        additional_notes,
                        created_at,
                        study_program:study_programs(id, name),
                        scanned_room:rooms(
                            id,
                            name,
                            building:building(id, name, campus_id)
                        )
                    `)
                    .gte('attendance_date', dateRange.start)
                    .lte('attendance_date', dateRange.end)
                    .order('attendance_date', { ascending: true })
                    .order('attendance_time', { ascending: true })
                    .range(from, to);

                if (studyProgramFilter !== 'all' && studyProgramFilter !== 'non_homebase') {
                    query = query.eq('study_program_id', studyProgramFilter);
                }
                if (statusFilter !== 'all') {
                    query = query.eq('verification_status', statusFilter);
                }

                const result = await query;
                if (result.error) throw result.error;

                const pageData = result.data || [];
                if (pageData.length === 0) {
                    hasMore = false;
                    break;
                }
                allData = [...allData, ...pageData];
                hasMore = pageData.length === PAGE_SIZE;
                page++;
            }


            // Bungkus dalam object agar kompatibel dengan kode di bawahnya
            const data = allData;
            const count = allData.length;

            toast.dismiss('retry-toast');

            // Fetch is_homebase dan full_name terbaru dari tabel users (Optimasi batching Fase 5)
            const lecturerIds = [...new Set((data || []).map(r => r.lecturer_user_id).filter(Boolean))];
            let homebaseMap: Record<string, boolean> = {};
            let userNameMap: Record<string, string> = {};

            if (lecturerIds.length > 0) {
                const chunks = chunkArray(lecturerIds, 50);
                const userResults = await Promise.all(
                    chunks.map(chunk =>
                        supabase
                            .from('users')
                            .select('id, full_name, is_homebase')
                            .in('id', chunk)
                    )
                );

                userResults.forEach(({ data: usersData, error: usersError }) => {
                    if (usersError) console.warn('Gagal memuat batch users:', usersError);
                    if (usersData) {
                        usersData.forEach(u => {
                            homebaseMap[u.id] = u.is_homebase ?? true;
                            if (u.full_name) userNameMap[u.id] = u.full_name;
                        });
                    }
                });
            }

            let enrichedData = (data || []).map(r => ({
                ...r,
                lecturer_name: (r.lecturer_user_id && userNameMap[r.lecturer_user_id]) ? userNameMap[r.lecturer_user_id] : r.lecturer_name,
                is_homebase: homebaseMap[r.lecturer_user_id] ?? true
            }));

            if (studyProgramFilter === 'non_homebase') {
                enrichedData = enrichedData.filter(r => r.is_homebase === false);
            }

            if (campusFilter !== 'all') {
                enrichedData = enrichedData.filter(r => {
                    const scannedRoom = r.scanned_room as any;
                    return scannedRoom?.building?.campus_id === campusFilter;
                });
            }

            setAttendanceRecords(enrichedData as unknown as AttendanceRecord[]);
            setTotalCount(enrichedData.length); // eslint-disable-line @typescript-eslint/no-unused-vars
            setCurrentPage(1);
        } catch (error: any) {
            toast.dismiss('retry-toast');
            // Abaikan error AbortError (request di-cancel karena filter berubah)
            if (error?.name === 'AbortError') return;
            toast.error(
                error?.code === '57014'
                    ? 'Query database timeout (57014) — silakan persempit rentang tanggal atau filter program studi'
                    : 'Gagal memuat data presensi: ' + (error?.message || 'Kesalahan jaringan'),
                { id: 'retry-toast', duration: 5000 }
            );
        } finally {
            setLoading(false);
        }
    };

    const fetchAllLecturers = async () => {
        try {
            const { data, error } = await supabase
                .from('users')
                .select('id, full_name, study_program_id, is_homebase')
                .eq('role', 'lecturer')
                .order('full_name');

            if (error) throw error;
            setAllLecturers(data || []);
        } catch (error) {
        }
    };

    // Fetch Attendance Settings
    const fetchWeekSettings = async () => {
        try {
            const { data, error } = await supabase
                .from('attendance_week_settings')
                .select('id, month, year, week_number, start_date, end_date, is_active')
                .eq('month', settingsMonth)
                .eq('year', settingsYear)
                .order('week_number');

            if (error) throw error;
            setWeekSettings(data || []);
        } catch (error) {
        }
    };

    const fetchSpecialDates = async () => {
        try {
            const { data, error } = await supabase
                .from('attendance_special_dates')
                .select('id, date, reason, month, year')
                .eq('month', settingsMonth)
                .eq('year', settingsYear)
                .order('date');

            if (error) throw error;
            setSpecialDates(data || []);
        } catch (error) {
        }
    };

    const fetchPaymentRates = async () => {
        try {
            const { data, error } = await supabase
                .from('attendance_payment_rates')
                .select('id, lecturer_type, rate, effective_month, effective_year')
                .eq('effective_month', settingsMonth)
                .eq('effective_year', settingsYear);

            if (error) throw error;
            setPaymentRates(data || []);
        } catch (error) {
        }
    };

    const fetchLectureSchedules = async () => {
        try {
            // Supabase defaults to max 1000 rows per query
            // We need to paginate to get ALL lecture schedules with safety cap (Fase 5)
            const PAGE_SIZE = 1000;
            const MAX_SCHEDULE_PAGES = 30; // Safety guard: max 30,000 jadwal
            let allData: LectureSchedule[] = [];
            let page = 0;
            let hasMore = true;

            while (hasMore && page < MAX_SCHEDULE_PAGES) {
                const from = page * PAGE_SIZE;
                const to = from + PAGE_SIZE - 1;

                const { data, error } = await supabase
                    .from('lecture_schedules')
                    .select('id, lecturer, lecturer_user_id, day, course_name, course_code, subject_study')
                    .range(from, to);

                if (error) throw error;

                if (data && data.length > 0) {
                    allData = [...allData, ...data];
                    hasMore = data.length === PAGE_SIZE;
                    page++;
                } else {
                    hasMore = false;
                    break;
                }
            }

            setLectureSchedules(allData);
        } catch (error) {
        }
    };

    // Save Week Setting
    const handleSaveWeekSetting = async () => {
        if (!newWeekSetting.start_date || !newWeekSetting.end_date) {
            toast.error('Tanggal mulai dan akhir harus diisi');
            return;
        }
        try {
            setSavingSettings(true);
            const { error } = await supabase
                .from('attendance_week_settings')
                .upsert({
                    ...newWeekSetting,
                    month: settingsMonth,
                    year: settingsYear,
                    created_by: profile?.id
                }, { onConflict: 'month,year,week_number' });

            if (error) throw error;
            toast.success('Pengaturan minggu berhasil disimpan');
            fetchWeekSettings();
            setNewWeekSetting({ ...newWeekSetting, start_date: '', end_date: '' });
        } catch (error) {
            toast.error('Gagal menyimpan pengaturan minggu');
        } finally {
            setSavingSettings(false);
        }
    };

    // Save Special Date
    const handleSaveSpecialDate = async () => {
        if (!newSpecialDate.date || !newSpecialDate.reason) {
            toast.error('Tanggal dan alasan harus diisi');
            return;
        }
        try {
            setSavingSettings(true);
            const dateObj = new Date(newSpecialDate.date);
            const { error } = await supabase
                .from('attendance_special_dates')
                .insert({
                    date: newSpecialDate.date,
                    reason: newSpecialDate.reason,
                    month: dateObj.getMonth() + 1,
                    year: dateObj.getFullYear(),
                    created_by: profile?.id
                });

            if (error) throw error;
            toast.success('Tanggal khusus berhasil ditambahkan');
            fetchSpecialDates();
            setNewSpecialDate({ date: '', reason: '' });
        } catch (error) {
            toast.error('Gagal menyimpan tanggal khusus');
        } finally {
            setSavingSettings(false);
        }
    };

    // Delete Special Date
    const handleDeleteSpecialDate = async (id: string) => {
        try {
            const { error } = await supabase
                .from('attendance_special_dates')
                .delete()
                .eq('id', id);

            if (error) throw error;
            toast.success('Tanggal khusus berhasil dihapus');
            fetchSpecialDates();
        } catch (error) {
            toast.error('Gagal menghapus tanggal khusus');
        }
    };

    // Save Payment Rate
    const handleSavePaymentRate = async (type: 'HBV' | 'NHBV', rate: number) => {
        try {
            setSavingSettings(true);
            const { error } = await supabase
                .from('attendance_payment_rates')
                .upsert({
                    lecturer_type: type,
                    rate: rate,
                    effective_month: settingsMonth,
                    effective_year: settingsYear,
                    created_by: profile?.id
                }, { onConflict: 'lecturer_type,effective_month,effective_year' });

            if (error) throw error;
            toast.success(`Tarif ${type} berhasil disimpan`);
            fetchPaymentRates();
        } catch (error) {
            toast.error('Gagal menyimpan tarif');
        } finally {
            setSavingSettings(false);
        }
    };

    // Fetch global settings
    const fetchGlobalSettings = async () => {
        try {
            const { data, error } = await supabase
                .from('attendance_global_settings')
                .select('id, is_attendance_disabled, disabled_from_date, disabled_message, max_weekly_attendance_hbv, max_weekly_attendance_nhbv')
                .limit(1)
                .maybeSingle();

            if (error) {
                return;
            }

            if (data) {
                setGlobalSettings({
                    is_attendance_disabled: data.is_attendance_disabled || false,
                    disabled_from_date: data.disabled_from_date || null,
                    disabled_message: data.disabled_message || 'Presensi transport sedang ditutup',
                    max_weekly_attendance_hbv: data.max_weekly_attendance_hbv ?? 3,
                    max_weekly_attendance_nhbv: data.max_weekly_attendance_nhbv ?? 2
                });
            }
        } catch (error) {
        }
    };

    // Save global settings (disable attendance)
    const handleSaveGlobalSettings = async () => {
        try {
            setSavingSettings(true);

            // Check if row exists
            const { data: existing } = await supabase
                .from('attendance_global_settings')
                .select('id')
                .limit(1)
                .maybeSingle();

            if (existing) {
                // Update existing row
                const { error } = await supabase
                    .from('attendance_global_settings')
                    .update({
                        is_attendance_disabled: globalSettings.is_attendance_disabled,
                        disabled_from_date: globalSettings.disabled_from_date,
                        disabled_message: globalSettings.disabled_message,
                        max_weekly_attendance_hbv: globalSettings.max_weekly_attendance_hbv,
                        max_weekly_attendance_nhbv: globalSettings.max_weekly_attendance_nhbv,
                        updated_by: profile?.id,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', existing.id);

                if (error) throw error;
            } else {
                // Insert new row
                const { error } = await supabase
                    .from('attendance_global_settings')
                    .insert({
                        is_attendance_disabled: globalSettings.is_attendance_disabled,
                        disabled_from_date: globalSettings.disabled_from_date,
                        disabled_message: globalSettings.disabled_message,
                        max_weekly_attendance_hbv: globalSettings.max_weekly_attendance_hbv,
                        max_weekly_attendance_nhbv: globalSettings.max_weekly_attendance_nhbv,
                        updated_by: profile?.id
                    });

                if (error) throw error;
            }

            toast.success('Pengaturan presensi berhasil disimpan');
        } catch (error) {
            toast.error('Gagal menyimpan pengaturan');
        } finally {
            setSavingSettings(false);
        }
    };

    // Handle Manual Attendance Save
    const handleSaveManualAttendance = async () => {
        if (!manualAttendance.lecturer_user_id) {
            toast.error('Pilih dosen terlebih dahulu');
            return;
        }
        if (!manualAttendance.attendance_date || !manualAttendance.attendance_time) {
            toast.error('Tanggal dan waktu harus diisi');
            return;
        }

        try {
            setSavingManualAttendance(true);

            // Find selected lecturer info
            const selectedLecturer = allLecturers.find(l => l.id === manualAttendance.lecturer_user_id);
            if (!selectedLecturer) {
                toast.error('Dosen tidak ditemukan');
                return;
            }

            const { error } = await supabase
                .from('lecturer_attendance')
                .insert({
                    lecturer_user_id: manualAttendance.lecturer_user_id,
                    lecturer_name: selectedLecturer.full_name,
                    attendance_date: manualAttendance.attendance_date,
                    attendance_time: manualAttendance.attendance_time + ':00',
                    purpose: manualAttendance.purpose,
                    purpose_description: manualAttendance.purpose_description || null,
                    additional_notes: manualAttendance.additional_notes
                        ? `[Input Manual oleh Admin] ${manualAttendance.additional_notes}`
                        : '[Input Manual oleh Admin]',
                    study_program_id: selectedLecturer.study_program_id || null,
                    verification_status: 'verified',
                    verified_by: profile?.id,
                    verified_at: new Date().toISOString(),
                    verified_notes: 'Input manual oleh admin',
                    is_included_in_recap: true,
                    schedule_type: 'manual'
                });

            if (error) throw error;

            toast.success(`Presensi ${selectedLecturer.full_name} berhasil ditambahkan`);
            setShowManualAttendanceModal(false);
            setLecturerSearchTerm('');
            setManualAttendance({
                lecturer_user_id: '',
                attendance_date: format(new Date(), 'yyyy-MM-dd'),
                attendance_time: format(new Date(), 'HH:mm'),
                purpose: 'mengajar',
                purpose_description: '',
                additional_notes: ''
            });
            fetchAttendanceRecords();
        } catch (error: any) {
            toast.error('Gagal menyimpan presensi manual');
        } finally {
            setSavingManualAttendance(false);
        }
    };

    // Fetch settings when modal opens or month/year changes
    useEffect(() => {
        if (showSettingsModal) {
            fetchWeekSettings();
            fetchSpecialDates();
            fetchPaymentRates();
            fetchLectureSchedules();
            fetchGlobalSettings();
        }
    }, [showSettingsModal, settingsMonth, settingsYear]);

    const calculateStats = () => {
        const total = attendanceRecords.length;
        const verified = attendanceRecords.filter(r => r.verification_status === 'verified').length;
        const pending = attendanceRecords.filter(r => r.verification_status === 'pending').length;
        const rejected = attendanceRecords.filter(r => r.verification_status === 'rejected').length;

        // FILTER: Only use APPROVED/VERIFIED records for charts and breakdown
        const validRecords = attendanceRecords.filter(r => r.verification_status === 'verified');

        // By purpose
        const purposeCounts: Record<string, number> = {};
        validRecords.forEach(r => {
            const purpose = r.purpose || 'lainnya';
            purposeCounts[purpose] = (purposeCounts[purpose] || 0) + 1;
        });
        const byPurpose = Object.entries(purposeCounts).map(([name, value]) => ({
            name: name === 'mengajar' ? 'Mengajar' : name === 'sidang' ? 'Sidang' : 'Lainnya',
            value,
            color: name === 'mengajar' ? '#3B82F6' : name === 'sidang' ? '#10B981' : '#F59E0B'
        }));

        // By study program with per-lecturer breakdown & fair intensity normalization
        // Non-homebase lecturers are grouped separately as "Dosen Non Homebase"
        const startDt = new Date(dateRange.start);
        const endDt = new Date(dateRange.end);
        const daysInRange = (!isNaN(startDt.getTime()) && !isNaN(endDt.getTime()))
            ? Math.max(1, Math.round((endDt.getTime() - startDt.getTime()) / (1000 * 60 * 60 * 24)) + 1)
            : 30;

        const spData: Record<string, { count: number; spId: string | null; lecturers: Record<string, number>; isNonHomebase?: boolean }> = {};
        if (studyProgramFilter === 'all') {
            studyPrograms.forEach(sp => {
                spData[sp.name] = { count: 0, spId: sp.id, lecturers: {} };
            });
        }
        validRecords.forEach(r => {
            if (r.is_homebase === false) {
                const key = '🏠 Dosen Non Homebase';
                if (!spData[key]) {
                    spData[key] = { count: 0, spId: null, lecturers: {}, isNonHomebase: true };
                }
                spData[key].count += 1;
                const lecturerName = r.lecturer_name || 'Tidak Diketahui';
                spData[key].lecturers[lecturerName] = (spData[key].lecturers[lecturerName] || 0) + 1;
            } else {
                const spName = r.study_program?.name || 'Tidak Diketahui';
                if (!spData[spName]) {
                    spData[spName] = { count: 0, spId: r.study_program_id || null, lecturers: {} };
                }
                if (!spData[spName].spId && r.study_program_id) {
                    spData[spName].spId = r.study_program_id;
                }
                spData[spName].count += 1;
                const lecturerName = r.lecturer_name || 'Tidak Diketahui';
                spData[spName].lecturers[lecturerName] = (spData[spName].lecturers[lecturerName] || 0) + 1;
            }
        });

        const byStudyProgram = Object.entries(spData)
            .map(([name, data]) => {
                const activeLecturersCount = Object.keys(data.lecturers).length;
                let totalLecturers = activeLecturersCount;
                if (data.isNonHomebase) {
                    const nhbCount = allLecturers.filter(l => l.is_homebase === false).length;
                    if (nhbCount > 0) totalLecturers = nhbCount;
                } else {
                    const matchedSp = data.spId
                        ? data.spId
                        : studyPrograms.find(sp => sp.name === name)?.id || null;
                    if (matchedSp) {
                        const prodiCount = allLecturers.filter(l => l.is_homebase !== false && l.study_program_id === matchedSp).length;
                        if (prodiCount > 0) totalLecturers = prodiCount;
                    }
                }
                const avgPerDay = Number((data.count / daysInRange).toFixed(2));
                const intensityPct = totalLecturers > 0
                    ? Number((((data.count / daysInRange) / totalLecturers) * 100).toFixed(1))
                    : 0;
                return {
                    name,
                    count: data.count,
                    totalLecturers,
                    avgPerDay,
                    intensityPct,
                    daysInRange,
                    lecturers: Object.entries(data.lecturers)
                        .map(([lecName, lecCount]) => ({ name: lecName, count: lecCount }))
                        .sort((a, b) => b.count - a.count)
                };
            })
            .sort((a, b) => b.intensityPct - a.intensityPct || b.count - a.count);

        // By lecturer (top 10)
        const lecturerCounts: Record<string, number> = {};
        validRecords.forEach(r => {
            const name = r.lecturer_name || 'Tidak Diketahui';
            lecturerCounts[name] = (lecturerCounts[name] || 0) + 1;
        });
        const byLecturer = Object.entries(lecturerCounts)
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 10);

        setStats({ total, verified, pending, rejected, byPurpose, byStudyProgram, byLecturer });
    };

    // Lecturer chart data filtered by selected study program AND verified status
    const lecturerChartData = useMemo(() => {
        const validRecords = attendanceRecords.filter(r => r.verification_status === 'verified');

        if (!recapSelectedProdi) {
            // If no prodi selected, show top 10 overall
            const lecturerCounts: Record<string, number> = {};
            validRecords.forEach(r => {
                const name = r.lecturer_name || 'Tidak Diketahui';
                lecturerCounts[name] = (lecturerCounts[name] || 0) + 1;
            });
            return Object.entries(lecturerCounts)
                .map(([name, count]) => ({ name, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 10);
        }

        // Handle non-homebase filter
        if (recapSelectedProdi === 'non_homebase') {
            // Get all non-homebase lecturers
            const nonHomebaseLecturers = allLecturers.filter((l: any) => l.is_homebase === false);

            // Count attendance for non-homebase lecturers
            const lecturerCounts: Record<string, number> = {};
            validRecords
                .filter(r => r.is_homebase === false)
                .forEach(r => {
                    const name = r.lecturer_name || 'Tidak Diketahui';
                    lecturerCounts[name] = (lecturerCounts[name] || 0) + 1;
                });

            // Create data with ALL non-homebase lecturers (including those with 0 attendance)
            return nonHomebaseLecturers
                .map(l => ({
                    name: l.full_name,
                    count: lecturerCounts[l.full_name] || 0
                }))
                .sort((a, b) => b.count - a.count);
        }

        // Get all lecturers from selected prodi
        const prodiLecturers = allLecturers.filter(l => l.study_program_id === recapSelectedProdi);

        // Count attendance for each lecturer
        const lecturerCounts: Record<string, number> = {};
        validRecords
            .filter(r => r.study_program_id === recapSelectedProdi)
            .forEach(r => {
                const name = r.lecturer_name || 'Tidak Diketahui';
                lecturerCounts[name] = (lecturerCounts[name] || 0) + 1;
            });

        // Create data with ALL lecturers (including those with 0 attendance)
        return prodiLecturers
            .map(l => ({
                name: l.full_name,
                count: lecturerCounts[l.full_name] || 0
            }))
            .sort((a, b) => b.count - a.count);
    }, [recapSelectedProdi, attendanceRecords, allLecturers]);

    // Fetch attendance details when a record is selected
    const fetchAttendanceDetails = async (attendanceId: string) => {
        try {
            setLoadingDetails(true);
            setSelectedRecordDetails([]);

            const { data, error } = await supabase
                .from('lecturer_attendance_details')
                .select('id, attendance_id, activity_type, course_name, course_code, study_program_name, class_group, semester, session_schedule_id, student_name, student_nim, session_type, role_in_session, scheduled_date, start_time, end_time, room_name')
                .eq('attendance_id', attendanceId)
                .order('start_time', { ascending: true });

            if (error) {
                // Table might not exist yet, don't show error
                return;
            }

            setSelectedRecordDetails(data || []);
        } catch (error) {
        } finally {
            setLoadingDetails(false);
        }
    };

    // Fetch matching bookings for scanned room & date (Fase 2)
    // Jika tidak ada booking di ruangan yang di-scan, fallback ke pencarian
    // berdasarkan nama dosen di seluruh ruangan pada hari yang sama.
    const fetchMatchingBookings = async (
        roomId?: string | null,
        attendanceDate?: string,
        fallbackRoomName?: string,
        lecturerName?: string
    ) => {
        const SELECT_FIELDS = `
                    id,
                    room_id,
                    start_time,
                    end_time,
                    purpose,
                    status,
                    notes,
                    sks,
                    class_type,
                    course_name,
                    course_code,
                    class_group,
                    lecturer_name,
                    lecture_schedule_id,
                    user_info,
                    user:users!bookings_user_id_fkey(
                        id,
                        full_name,
                        identity_number,
                        phone_number,
                        email
                    )
                `;
        try {
            setLoadingBookings(true);
            if (!attendanceDate) {
                setMatchingBookings([]);
                return;
            }

            let effectiveRoomId = roomId;

            // Fallback: jika scanned_room_id null tapi ada nama ruangan dari jadwal
            if (!effectiveRoomId && fallbackRoomName) {
                const { data: foundRoom } = await supabase
                    .from('rooms')
                    .select('id')
                    .ilike('name', fallbackRoomName.trim())
                    .maybeSingle();
                if (foundRoom?.id) {
                    effectiveRoomId = foundRoom.id;
                }
            }

            // Rentang waktu hari tersebut dalam timezone WIB (+07:00)
            const startOfDay = `${attendanceDate}T00:00:00+07:00`;
            const endOfDay = `${attendanceDate}T23:59:59+07:00`;

            // ─── Query 1: Booking di ruangan yang di-scan dosen ───
            let roomBookings: MatchingBooking[] = [];
            if (effectiveRoomId) {
                const { data, error } = await supabase
                    .from('bookings')
                    .select(SELECT_FIELDS)
                    .eq('room_id', effectiveRoomId)
                    .gte('end_time', startOfDay)
                    .lte('start_time', endOfDay)
                    .in('status', ['borrowed', 'completed'])
                    .order('start_time', { ascending: true });

                if (error) {
                    console.error('Error fetching room bookings:', error);
                } else {
                    roomBookings = (data as unknown as MatchingBooking[]) || [];
                }
            }

            // ─── Query 2 (Fallback): Cari booking berdasarkan nama dosen ───
            // Diperlukan saat dosen scan di ruangan berbeda dari ruangan yang dipesan mahasiswa
            // (misal: scan di "Ruang Pelayanan" tapi mahasiswa booking GK.2.03)
            let lecturerBookings: MatchingBooking[] = [];
            if (lecturerName) {
                // Ekstrak nama inti dosen (hapus gelar) untuk pencarian yang fleksibel
                const nameParts = lecturerName
                    .replace(/\b(dr|prof|ir|drs|dra|m\.pd|s\.pd|s\.e|m\.m|m\.kom|s\.kom|m\.sc|ph\.d|m\.t|s\.t|m\.hum|s\.sos|m\.a|m\.si|s\.si|s\.h|m\.h|b\.a|m\.phil)\b\.?/gi, '')
                    .trim()
                    .split(/\s+/)
                    .filter(w => w.length > 3);

                if (nameParts.length > 0) {
                    // Gunakan kata terpanjang sebagai kunci pencarian (paling unik)
                    const searchWord = nameParts.sort((a, b) => b.length - a.length)[0];
                    const { data, error } = await supabase
                        .from('bookings')
                        .select(SELECT_FIELDS)
                        .ilike('lecturer_name', `%${searchWord}%`)
                        .gte('end_time', startOfDay)
                        .lte('start_time', endOfDay)
                        .in('status', ['borrowed', 'completed'])
                        .order('start_time', { ascending: true });

                    if (error) {
                        console.error('Error fetching lecturer bookings:', error);
                    } else {
                        lecturerBookings = (data as unknown as MatchingBooking[]) || [];
                    }
                }
            }

            // Gabungkan: room bookings + lecturer bookings (dedup by id)
            const seenIds = new Set<string>();
            const combined: MatchingBooking[] = [];
            for (const b of [...roomBookings, ...lecturerBookings]) {
                if (!seenIds.has(b.id)) {
                    seenIds.add(b.id);
                    combined.push(b);
                }
            }

            // Hubungkan dengan tabel lecture_schedules jika booking memiliki lecture_schedule_id
            const scheduleIds = combined
                .map(b => b.lecture_schedule_id)
                .filter((id): id is string => Boolean(id));

            if (scheduleIds.length > 0) {
                try {
                    const { data: schedules } = await supabase
                        .from('lecture_schedules')
                        .select('id, course_name, course_code, class, lecturer')
                        .in('id', scheduleIds);

                    if (schedules && schedules.length > 0) {
                        const schedMap = new Map(schedules.map(s => [s.id, s]));
                        for (const b of combined) {
                            if (b.lecture_schedule_id && schedMap.has(b.lecture_schedule_id)) {
                                const s = schedMap.get(b.lecture_schedule_id)!;
                                if (!b.course_name) b.course_name = s.course_name;
                                if (!b.course_code) b.course_code = s.course_code;
                                if (!b.class_group) b.class_group = s.class;
                                if (!b.lecturer_name) b.lecturer_name = s.lecturer;
                            }
                        }
                    }
                } catch (schedErr) {
                    console.warn('Could not enrich bookings with lecture schedules:', schedErr);
                }
            }

            // Ambil data nama ruangan untuk setiap booking dari tabel rooms
            const roomIds = combined
                .map(b => b.room_id)
                .filter((id): id is string => Boolean(id));

            if (roomIds.length > 0) {
                try {
                    const { data: roomsData } = await supabase
                        .from('rooms')
                        .select('id, name, code')
                        .in('id', roomIds);

                    if (roomsData && roomsData.length > 0) {
                        const roomMap = new Map(roomsData.map(r => [r.id, r]));
                        for (const b of combined) {
                            if (b.room_id && roomMap.has(b.room_id)) {
                                b.room = roomMap.get(b.room_id)!;
                            }
                        }
                    }
                } catch (roomErr) {
                    console.warn('Could not fetch room details for bookings:', roomErr);
                }
            }

            setMatchingBookings(combined);
        } catch (err) {
            console.error('Failed to fetch matching bookings:', err);
            setMatchingBookings([]);
        } finally {
            setLoadingBookings(false);
        }
    };

    // Handle selecting a record (fetch details, photo, and matching bookings lazily)
    const handleSelectRecord = async (record: AttendanceRecord) => {
        setSelectedRecord(record);
        setVerificationNotes(record.verified_notes || '');
        setLoadingPhoto(true); // Mulai skeleton foto
        setMatchingBookings([]);
        setLoadingBookings(true);

        // Fetch details, matching bookings, dan photo secara parallel — ketiganya lazy
        await Promise.all([
            fetchAttendanceDetails(record.id),
            fetchMatchingBookings(record.scanned_room_id, record.attendance_date, record.scanned_room?.name, record.lecturer_name),

            // Lazy fetch photo_capture — hanya dipanggil saat modal dibuka
            supabase
                .from('lecturer_attendance')
                .select('id, photo_capture')
                .eq('id', record.id)
                .maybeSingle()
                .then(({ data: photoData }) => {
                    if (photoData?.photo_capture) {
                        setSelectedRecord(prev =>
                            prev ? { ...prev, photo_capture: photoData.photo_capture } : prev
                        );
                    }
                })
                .finally(() => setLoadingPhoto(false))
        ]);
    };

    const handleVerify = async (status: 'verified' | 'rejected') => {
        if (!selectedRecord) return;

        const recordId = selectedRecord.id;

        console.log('[handleVerify] Mulai verifikasi:', { recordId, status, profileId: profile?.id });

        try {
            setProcessing(true);

            // Gunakan .select() agar Supabase mengembalikan baris yang ter-update.
            // Jika data kosong ([]) meski error null → RLS memblokir UPDATE ini.
            const { data: updatedRows, error } = await supabase
                .from('lecturer_attendance')
                .update({
                    verification_status: status,
                    verified_by: profile?.id,
                    verified_at: new Date().toISOString(),
                    verified_notes: verificationNotes,
                    is_included_in_recap: status === 'verified'
                })
                .eq('id', recordId)
                .select('id, verification_status');

            console.log('[handleVerify] Hasil update:', { updatedRows, error });

            if (error) throw error;

            // Deteksi RLS blocking: query berhasil (error null) tapi 0 baris ter-update
            if (!updatedRows || updatedRows.length === 0) {
                console.error('[handleVerify] RLS BLOCKING: 0 baris ter-update! Cek policy UPDATE di tabel lecturer_attendance.');
                toast.error('Verifikasi gagal: Akses ditolak oleh database (RLS). Hubungi administrator.');
                return;
            }

            console.log('[handleVerify] Berhasil update', updatedRows.length, 'baris:', updatedRows);

            // Update state lokal agar UI langsung berubah
            setAttendanceRecords(prev =>
                prev.map(r =>
                    r.id === recordId
                        ? {
                            ...r,
                            verification_status: status,
                            verified_by: profile?.id,
                            verified_at: new Date().toISOString(),
                            verified_notes: verificationNotes,
                            is_included_in_recap: status === 'verified'
                        }
                        : r
                )
            );

            toast.success(status === 'verified' ? 'Presensi berhasil diverifikasi' : 'Presensi ditolak');
            setSelectedRecord(null);
            setVerificationNotes('');
            setMatchingBookings([]);
            setLoadingBookings(false);

            // Fetch ulang di background untuk sinkronisasi penuh dengan server
            fetchAttendanceRecords();
        } catch (error: any) {
            console.error('[handleVerify] Error:', error);
            toast.error('Gagal memproses verifikasi: ' + (error?.message || 'Kesalahan tidak diketahui'));
        } finally {
            setProcessing(false);
        }
    };

    const handleDelete = async (recordId: string, lecturerName: string) => {
        if (!confirm(`Apakah Anda yakin ingin menghapus data presensi ${lecturerName}?`)) {
            return;
        }

        try {
            const { error } = await supabase
                .from('lecturer_attendance')
                .delete()
                .eq('id', recordId);

            if (error) throw error;

            toast.success('Data presensi berhasil dihapus');
            fetchAttendanceRecords();
        } catch (error: any) {
            toast.error('Gagal menghapus data presensi');
        }
    };

    const handleOpenEditAttendance = (record: AttendanceRecord) => {
        setEditingRecord(record);
        setEditSelectedLecturerId(record.lecturer_user_id);
        const currentLecturer = allLecturers.find(l => l.id === record.lecturer_user_id);
        setEditLecturerSearchTerm(currentLecturer ? currentLecturer.full_name + (currentLecturer.is_homebase === false ? ' (Non-HB)' : '') : record.lecturer_name);
        setShowEditAttendanceModal(true);
    };

    const handleSaveEditAttendance = async () => {
        if (!editingRecord || !editSelectedLecturerId) {
            toast.error('Pilih dosen terlebih dahulu');
            return;
        }

        const selectedLecturer = allLecturers.find(l => l.id === editSelectedLecturerId);
        if (!selectedLecturer) {
            toast.error('Dosen tidak ditemukan');
            return;
        }

        try {
            setSavingEditAttendance(true);
            const { error } = await supabase
                .from('lecturer_attendance')
                .update({
                    lecturer_user_id: selectedLecturer.id,
                    lecturer_name: selectedLecturer.full_name,
                    study_program_id: selectedLecturer.study_program_id || null,
                })
                .eq('id', editingRecord.id);

            if (error) throw error;

            toast.success(`Data presensi berhasil diperbarui ke ${selectedLecturer.full_name}`);
            setShowEditAttendanceModal(false);
            setEditingRecord(null);
            setEditLecturerSearchTerm('');
            setEditSelectedLecturerId('');
            fetchAttendanceRecords();
        } catch (error: any) {
            toast.error('Gagal memperbarui data presensi');
        } finally {
            setSavingEditAttendance(false);
        }
    };

    const exportToPDF = () => {
        try {
            const verifiedRecords = attendanceRecords.filter(r => r.verification_status === 'verified');
            if (verifiedRecords.length === 0) {
                toast.error('Tidak ada data terverifikasi untuk diekspor');
                return;
            }

            // Deduplikasi presensi per dosen per tanggal (1 transport harian per dosen per hari)
            const deduplicatedMap = new Map<string, AttendanceRecord & {
                sessionCount: number;
                allPurposes: string[];
            }>();

            verifiedRecords.forEach(record => {
                const key = `${record.lecturer_user_id || record.lecturer_name}_${record.attendance_date}`;
                if (!deduplicatedMap.has(key)) {
                    deduplicatedMap.set(key, {
                        ...record,
                        sessionCount: 1,
                        allPurposes: [record.purpose]
                    });
                } else {
                    const existing = deduplicatedMap.get(key)!;
                    existing.sessionCount += 1;
                    if (record.purpose && !existing.allPurposes.includes(record.purpose)) {
                        existing.allPurposes.push(record.purpose);
                    }
                    // Simpan waktu scan presensi paling awal
                    if (record.attendance_time && (!existing.attendance_time || record.attendance_time < existing.attendance_time)) {
                        existing.attendance_time = record.attendance_time;
                    }
                }
            });

            const displayRecords = Array.from(deduplicatedMap.values()).sort((a, b) => {
                const dateCmp = a.attendance_date.localeCompare(b.attendance_date);
                if (dateCmp !== 0) return dateCmp;
                return (a.lecturer_name || '').localeCompare(b.lecturer_name || '');
            });

            const doc = new jsPDF();

            // Header
            doc.setFontSize(18);
            doc.setTextColor(40, 40, 40);
            doc.text('Rekap Kehadiran Dosen', 20, 20);

            doc.setFontSize(10);
            doc.setTextColor(100, 100, 100);
            doc.text(`Periode: ${format(new Date(dateRange.start), 'd MMM yyyy', { locale: localeId })} - ${format(new Date(dateRange.end), 'd MMM yyyy', { locale: localeId })}`, 20, 30);
            doc.text(`Dibuat: ${format(new Date(), 'd MMMM yyyy HH:mm', { locale: localeId })}`, 20, 36);
            doc.text(`Total: ${displayRecords.length} hari kehadiran terverifikasi (${verifiedRecords.length} total sesi)`, 20, 42);

            // Table header
            let y = 55;
            doc.setFillColor(59, 130, 246);
            doc.rect(20, y - 6, 170, 10, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(9);
            doc.setFont('helvetica', 'bold');
            doc.text('No', 25, y);
            doc.text('Nama Dosen', 35, y);
            doc.text('Tanggal', 95, y);
            doc.text('Waktu', 125, y);
            doc.text('Tujuan / Sesi', 150, y);

            y += 10;
            doc.setTextColor(40, 40, 40);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);

            displayRecords.forEach((record, index) => {
                if (y > 270) {
                    doc.addPage();
                    y = 20;
                }

                if (index % 2 === 0) {
                    doc.setFillColor(245, 247, 250);
                    doc.rect(20, y - 5, 170, 8, 'F');
                }

                const formattedPurposes = (record.allPurposes || [record.purpose])
                    .filter(Boolean)
                    .map((p: string) => p === 'mengajar' ? 'Mengajar' : p === 'sidang' ? 'Sidang' : p);
                const uniquePurposes = [...new Set(formattedPurposes)];
                const purposeText = `${uniquePurposes.length > 0 ? uniquePurposes.join(' & ') : 'Lainnya'}${record.sessionCount > 1 ? ` (${record.sessionCount} Sesi)` : ''}`;

                doc.text((index + 1).toString(), 25, y);
                doc.text(record.lecturer_name.substring(0, 30), 35, y);
                doc.text(format(new Date(record.attendance_date), 'dd/MM/yyyy'), 95, y);
                doc.text(record.attendance_time?.substring(0, 5) || '-', 125, y);
                doc.text(purposeText, 150, y);

                y += 8;
            });

            // Footer
            const pageCount = doc.getNumberOfPages();
            for (let i = 1; i <= pageCount; i++) {
                doc.setPage(i);
                doc.setFontSize(8);
                doc.setTextColor(100, 100, 100);
                doc.text(`Halaman ${i} dari ${pageCount} - SIMPEL Kuliah`, 20, 285);
            }

            doc.save(`Rekap_Kehadiran_Dosen_${format(new Date(), 'yyyy-MM-dd')}.pdf`);
            toast.success('PDF berhasil diunduh');
        } catch (error) {
            toast.error('Gagal membuat PDF');
        }
    };

    // ==========================================
    // LAMPIRAN LPJ PDF GENERATOR
    // Format: DAFTAR HADIR DOSEN (HOME BASE / NON HOME BASE)
    // Per-day report (single date)
    // ==========================================
    // ==========================================
    // LAMPIRAN LPJ PDF GENERATOR (REFINED)
    // ==========================================
    const generateLPJPDF = async (type: 'homebase' | 'non_homebase', selectedDate: string) => {
        try {
            // ─── FETCH LANGSUNG DARI DB (BUKAN dari attendanceRecords state) ────────
            // attendanceRecords di state bisa terfilter oleh statusFilter UI (misal: 'pending'),
            // sehingga data 'verified' tidak akan muncul di state.
            // Solusi: selalu fetch fresh dari DB dengan filter verified + tanggal yang dipilih.
            toast.loading('Memuat data LPJ...', { id: 'lpj-loading' });

            const { data: rawRecordsForDate, error: fetchError } = await supabase
                .from('lecturer_attendance')
                .select(`
                    id,
                    lecturer_user_id,
                    lecturer_name,
                    attendance_date,
                    attendance_time,
                    purpose,
                    purpose_description,
                    verification_status,
                    is_included_in_recap,
                    study_program_id,
                    scanned_room_id,
                    additional_notes,
                    study_program:study_programs(id, name),
                    scanned_room:rooms(id, name, building:building(id, name, campus_id))
                `)
                .eq('verification_status', 'verified')
                .eq('attendance_date', selectedDate)
                .order('attendance_time', { ascending: true });

            toast.dismiss('lpj-loading');

            if (fetchError) throw fetchError;

            // Enrich dengan is_homebase dari tabel users
            const lecturerIds = [...new Set((rawRecordsForDate || []).map((r: any) => r.lecturer_user_id).filter(Boolean))];
            let homebaseMap: Record<string, boolean> = {};
            if (lecturerIds.length > 0) {
                const { data: usersData } = await supabase
                    .from('users')
                    .select('id, is_homebase')
                    .in('id', lecturerIds);
                if (usersData) {
                    usersData.forEach((u: any) => { homebaseMap[u.id] = u.is_homebase ?? true; });
                }
            }

            const recordsForDate = (rawRecordsForDate || []).map((r: any) => ({
                ...r,
                is_homebase: homebaseMap[r.lecturer_user_id] ?? true,
            })) as AttendanceRecord[];

            console.log(`Found ${recordsForDate.length} verified records for date ${selectedDate} (fetched directly from DB)`);

            if (recordsForDate.length === 0) {
                toast.error(`Tidak ada data terverifikasi untuk tanggal ${format(new Date(selectedDate), 'd MMMM yyyy', { locale: localeId })}`);
                return;
            }

            // ─── FETCH DETAILS, USERS & SIGNATURE URL LANGSUNG DARI DB (Optimasi Batching Fase 5) ───
            const attendanceIds = recordsForDate.map(r => r.id).filter(Boolean);
            const lecturerUserIds = [...new Set(recordsForDate.map(r => r.lecturer_user_id).filter(Boolean))];

            // 1. Fetch data users terbaru (nama & gelar terkini + status homebase) dengan chunking 50 ID
            let lpjUserMap: Record<string, { full_name: string; is_homebase: boolean }> = {};
            if (lecturerUserIds.length > 0) {
                const userChunks = chunkArray(lecturerUserIds, 50);
                const userResults = await Promise.all(
                    userChunks.map(chunk =>
                        supabase
                            .from('users')
                            .select('id, full_name, is_homebase')
                            .in('id', chunk)
                    )
                );

                userResults.forEach(({ data: usersData, error: usersError }) => {
                    if (usersError) console.warn('Gagal memuat batch users untuk LPJ:', usersError);
                    if (usersData) {
                        usersData.forEach((u: any) => {
                            lpjUserMap[u.id] = {
                                full_name: u.full_name,
                                is_homebase: u.is_homebase ?? true
                            };
                        });
                    }
                });
            }

            // 2. Fetch details (class_group, course_name, dsb) dari lecturer_attendance_details dengan chunking 50 ID
            let detailsMap: Record<string, any[]> = {};
            if (attendanceIds.length > 0) {
                const detailChunks = chunkArray(attendanceIds, 50);
                const detailResults = await Promise.all(
                    detailChunks.map(chunk =>
                        supabase
                            .from('lecturer_attendance_details')
                            .select('id, attendance_id, activity_type, course_name, course_code, study_program_name, class_group, semester, session_schedule_id, student_name, student_nim, session_type, role_in_session, scheduled_date, start_time, end_time, room_name')
                            .in('attendance_id', chunk)
                    )
                );

                detailResults.forEach(({ data: detailsData, error: detailsError }) => {
                    if (detailsError) console.warn('Gagal memuat batch details untuk LPJ:', detailsError);
                    if (detailsData) {
                        detailsData.forEach((d: any) => {
                            if (!detailsMap[d.attendance_id]) detailsMap[d.attendance_id] = [];
                            detailsMap[d.attendance_id].push(d);
                        });
                    }
                });
            }

            // 3. Fetch signature_url dari tabel lecturer_attendance dengan chunking 50 ID
            let signatureMap: Record<string, string | null> = {};
            if (attendanceIds.length > 0) {
                const sigChunks = chunkArray(attendanceIds, 50);
                const sigResults = await Promise.all(
                    sigChunks.map(chunk =>
                        supabase
                            .from('lecturer_attendance')
                            .select('id, signature_url')
                            .in('id', chunk)
                    )
                );

                sigResults.forEach(({ data: sigData, error: sigError }) => {
                    if (sigError) console.warn('Gagal memuat batch signature untuk LPJ:', sigError);
                    if (sigData) {
                        sigData.forEach((s: any) => {
                            signatureMap[s.id] = s.signature_url || null;
                        });
                    }
                });
            }

            // Enrich recordsForDate dengan data user terkini, details, dan signature_url
            const enrichedRecords = recordsForDate.map(r => {
                const userLatest = r.lecturer_user_id ? lpjUserMap[r.lecturer_user_id] : null;
                return {
                    ...r,
                    lecturer_name: userLatest?.full_name || r.lecturer_name,
                    is_homebase: userLatest ? userLatest.is_homebase : (r.is_homebase ?? true),
                    details: detailsMap[r.id] || (r.details ?? []),
                    signature_url: signatureMap[r.id] ?? (r as any).signature_url ?? null,
                };
            });


            // Group records
            const lecturerMap = new Map<string, {
                lecturerId: string;
                lecturerName: string;
                prodi: string;
                courses: string[];
                classes: string[];
                signatureUrl: string | null;
                isHomebase: boolean;
            }>();

            enrichedRecords.forEach(record => {
                const isHomebase = record.is_homebase ?? true;
                if (type === 'homebase' && !isHomebase) return;
                if (type === 'non_homebase' && isHomebase) return;

                const normalizedName = (record.lecturer_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
                const key = record.lecturer_user_id
                    ? `uid_${record.lecturer_user_id}`
                    : `name_${normalizedName}`;
                const details = (record as any).details || [];

                let courses = details.map((d: any) => d?.course_name).filter(Boolean);
                // Deduplicate courses immediately
                courses = [...new Set(courses)];

                // Fallback to purpose if no courses
                if (courses.length === 0) {
                    const purpose = record.purpose_description || record.purpose;
                    if (purpose) courses = [purpose];
                }

                let classesRaw = details.map((d: any) => d?.class_group).filter(Boolean);
                // Format and Dedupe classes
                let classes = [...new Set(classesRaw.map((c: string) => {
                    const s = String(c);
                    return s.toLowerCase().includes('rombel') ? s : `rombel ${s}`;
                }))];

                if (classes.length === 0) classes = ['-'];

                let prodi = '';
                if (details.length > 0) {
                    // Extract unique prodis from details
                    const prodis = details.map((d: any) => d?.study_program_name).filter(Boolean);
                    const uniqueProdis = [...new Set(prodis)];

                    if (uniqueProdis.length > 0) {
                        prodi = uniqueProdis.join(', ');
                    } else {
                        prodi = record.study_program?.name || '-';
                    }
                } else {
                    prodi = record.study_program?.name || '-';
                }

                if (lecturerMap.has(key)) {
                    const existing = lecturerMap.get(key)!;
                    courses.forEach(c => { if (!existing.courses.includes(c)) existing.courses.push(c); });
                    classes.forEach(c => { if (!existing.classes.includes(c)) existing.classes.push(c); });
                    if (!existing.signatureUrl && (record as any).signature_url) {
                        existing.signatureUrl = (record as any).signature_url;
                    }
                } else {
                    lecturerMap.set(key, {
                        lecturerId: record.lecturer_user_id,
                        lecturerName: record.lecturer_name || 'Unknown',
                        prodi: prodi,
                        courses: courses,
                        classes: classes,
                        signatureUrl: (record as any).signature_url || null,
                        isHomebase: isHomebase
                    });
                }
            });

            const entries = Array.from(lecturerMap.values());
            if (entries.length === 0) {
                toast.error(`Tidak ada data dosen ${type === 'homebase' ? 'homebase' : 'non-homebase'} untuk tanggal tersebut`);
                return;
            }

            const doc = new jsPDF();
            const dateObj = new Date(selectedDate);

            // Header
            doc.setFontSize(12);
            doc.setFont('helvetica', 'bold');
            doc.text(`DAFTAR HADIR DOSEN (${type === 'homebase' ? 'HOME BASE' : 'NON HOME BASE'}) FAKULTAS VOKASI`, 105, 15, { align: 'center' });
            doc.setFontSize(10);
            doc.text('SEMESTER GENAP TAHUN 2025/2026', 105, 22, { align: 'center' });

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(11);
            doc.text(`HARI         : ${format(dateObj, 'EEEE', { locale: localeId }).toUpperCase()}`, 14, 35);
            doc.text(`TANGGAL   : ${format(dateObj, 'd MMMM yyyy', { locale: localeId })}`, 14, 42);

            // Table Config - Adjusted widths for font size 11
            const tableStartY = 50;
            // NO(10), NAMA(42), PRODI(32), MATA KULIAH(45), KELAS(25), TTD(28) = 182mm total
            const colWidths = [10, 42, 32, 45, 25, 28];
            const headers = ['NO', 'NAMA', 'PRODI', 'MATA KULIAH', 'KELAS', 'TTD'];
            const tableWidth = colWidths.reduce((a, b) => a + b, 0);

            // Draw Header
            let x = 14;
            doc.setFillColor(240, 240, 240);
            doc.rect(14, tableStartY, tableWidth, 10, 'FD');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(11);

            headers.forEach((header, i) => {
                doc.text(header, x + 2, tableStartY + 7);
                x += colWidths[i];
            });

            // Draw Rows with font size 11
            doc.setFont('helvetica', 'normal');
            let currentY = tableStartY + 10;
            const maxRowHeight = 14; // Increased for font size 11

            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];

                // Check if we need a new page (leave space for potential QR)
                if (currentY + maxRowHeight > 270) {
                    doc.addPage();
                    currentY = 20;

                    // Redraw header on new page
                    doc.setFillColor(240, 240, 240);
                    doc.rect(14, currentY, tableWidth, 10, 'FD');
                    doc.setFont('helvetica', 'bold');
                    doc.setFontSize(11);
                    x = 14;
                    headers.forEach((header, idx) => {
                        doc.text(header, x + 2, currentY + 7);
                        x += colWidths[idx];
                    });
                    doc.setFont('helvetica', 'normal');
                    currentY += 10;
                }

                x = 14;
                doc.setFontSize(11);

                // Draw row borders
                let tempX = x;
                colWidths.forEach(width => {
                    doc.rect(tempX, currentY, width, maxRowHeight);
                    tempX += width;
                });

                // NO
                doc.text((i + 1).toString(), x + 3, currentY + 9);
                x += colWidths[0];

                // NAME - use smaller font if text is too long
                doc.setFontSize(10);
                let nameLines = doc.splitTextToSize(entry.lecturerName, colWidths[1] - 4);
                if (nameLines.length > 2) {
                    doc.setFontSize(8);
                    nameLines = doc.splitTextToSize(entry.lecturerName, colWidths[1] - 4);
                    if (nameLines.length > 2) {
                        nameLines = nameLines.slice(0, 2);
                        nameLines[1] = nameLines[1]?.substring(0, nameLines[1].length - 3) + '...';
                    }
                }
                doc.text(nameLines, x + 2, currentY + 6);
                doc.setFontSize(11);
                x += colWidths[1];

                // PRODI
                doc.setFontSize(10);
                let prodiLines = doc.splitTextToSize(entry.prodi, colWidths[2] - 4);
                if (prodiLines.length > 2) {
                    doc.setFontSize(8);
                    prodiLines = doc.splitTextToSize(entry.prodi, colWidths[2] - 4);
                    if (prodiLines.length > 2) {
                        prodiLines = prodiLines.slice(0, 2);
                        prodiLines[1] = prodiLines[1]?.substring(0, prodiLines[1].length - 3) + '...';
                    }
                }
                doc.text(prodiLines, x + 2, currentY + 6);
                doc.setFontSize(11);
                x += colWidths[2];

                // MATA KULIAH
                doc.setFontSize(10);
                let mkText = entry.courses.join(', ');
                let mkLines = doc.splitTextToSize(mkText, colWidths[3] - 4);
                if (mkLines.length > 2) {
                    doc.setFontSize(8);
                    mkLines = doc.splitTextToSize(mkText, colWidths[3] - 4);
                    if (mkLines.length > 2) {
                        mkLines = mkLines.slice(0, 2);
                        mkLines[1] = mkLines[1]?.substring(0, mkLines[1].length - 3) + '...';
                    }
                }
                doc.text(mkLines, x + 2, currentY + 6);
                doc.setFontSize(11);
                x += colWidths[3];

                // KELAS
                doc.setFontSize(10);
                const kelasText = entry.classes.join(', ');
                let kelasLines = doc.splitTextToSize(kelasText, colWidths[4] - 4);
                if (kelasLines.length > 2) {
                    doc.setFontSize(8);
                    kelasLines = doc.splitTextToSize(kelasText, colWidths[4] - 4);
                    if (kelasLines.length > 2) {
                        kelasLines = kelasLines.slice(0, 2);
                        kelasLines[1] = kelasLines[1]?.substring(0, kelasLines[1].length - 3) + '...';
                    }
                }
                doc.text(kelasLines, x + 2, currentY + 6);
                doc.setFontSize(11);
                x += colWidths[4];

                // TTD (Signature)
                if (entry.signatureUrl) {
                    try {
                        doc.addImage(entry.signatureUrl, 'PNG', x + 2, currentY + 2, 24, 10);
                    } catch (e) {
                        doc.text('-', x + colWidths[5] / 2, currentY + 9, { align: 'center' });
                    }
                } else {
                    doc.text('-', x + colWidths[5] / 2, currentY + 9, { align: 'center' });
                }

                currentY += maxRowHeight;
            }

            // ============================================
            // QR CODE POSITIONED BELOW TABLE (DYNAMIC)
            // Following the table rows, right-aligned
            // ============================================
            const qrSize = 30; // QR code size (30mm x 30mm)
            const qrX = 14 + tableWidth - qrSize; // Right side of table
            let qrY = currentY + 10; // 10mm below the last row

            // If QR would go off page, add new page
            if (qrY + qrSize + 10 > 280) {
                doc.addPage();
                qrY = 30;
            }

            // QR code URL pointing to the new daily attendance detail page
            const detailUrl = `${window.location.origin}/#/attendance-daily-detail?date=${selectedDate}&type=${type}`;

            try {
                const qrDataUrl = await QRCode.toDataURL(detailUrl, { margin: 1, width: 200, errorCorrectionLevel: 'M' });

                // Draw label above QR
                doc.setFontSize(9);
                doc.setFont('helvetica', 'italic');
                doc.text('Scan untuk verifikasi:', qrX, qrY - 3);

                // Draw QR code
                doc.addImage(qrDataUrl, 'PNG', qrX, qrY, qrSize, qrSize);

                // Draw border around QR
                doc.setDrawColor(180, 180, 180);
                doc.rect(qrX - 1, qrY - 1, qrSize + 2, qrSize + 2);

            } catch (qrErr) {
            }

            // Page Numbers
            const pageCount = (doc as any).internal.getNumberOfPages();
            for (let i = 1; i <= pageCount; i++) {
                doc.setPage(i);
                doc.setFontSize(10);
                doc.text(`Halaman ${i} dari ${pageCount}`, 105, 290, { align: 'center' });
            }

            const typeLabel = type === 'homebase' ? 'Homebase' : 'Non_Homebase';
            const filename = `Lampiran_LPJ_${typeLabel}_${format(new Date(selectedDate), 'yyyy-MM-dd')}.pdf`;
            doc.save(filename);
            toast.success(`Lampiran LPJ berhasil diunduh`);

        } catch (error: any) {
            if (error?.code === '57014') {
                toast.error('Query database timeout (57014) saat membuat LPJ. Silakan coba lagi beberapa saat.');
            } else {
                toast.error('Gagal membuat PDF: ' + (error?.message || 'Terjadi kesalahan'));
            }
        }
    };

    const exportToExcel = async () => {
        try {
            // ─── QUICK CHECK: Apakah ada data verified di state ──────────────
            // (Hanya untuk pesan awal; data sebenarnya di-fetch fresh dari DB di bawah)
            if (attendanceRecords.filter(r => r.verification_status === 'verified').length === 0) {
                toast.error('Tidak ada data terverifikasi untuk diekspor');
                return;
            }

            // ─── FETCH BATAS MINGGUAN LANGSUNG DARI DATABASE ──────────────
            // Jangan pakai state globalSettings — mungkin belum ter-load
            // jika admin belum buka modal settings sebelum export.
            const { data: dbSettings, error: settingsError } = await supabase
                .from('attendance_global_settings')
                .select('max_weekly_attendance_hbv, max_weekly_attendance_nhbv')
                .limit(1)
                .maybeSingle();

            if (settingsError) {
            }

            // Gunakan nilai DB, fallback ke 3/2 jika belum ada setting
            const maxWeeklyHBV: number = dbSettings?.max_weekly_attendance_hbv ?? 3;
            const maxWeeklyNHBV: number = dbSettings?.max_weekly_attendance_nhbv ?? 2;


            // ─── FETCH HARI LIBUR (SPECIAL DATES) ─────────────────────────
            const exportMonth = dateRange.start ? new Date(dateRange.start).getMonth() + 1 : new Date().getMonth() + 1;
            const exportYear = dateRange.start ? new Date(dateRange.start).getFullYear() : new Date().getFullYear();

            const { data: holidayData } = await supabase
                .from('attendance_special_dates')
                .select('id, date, reason, month, year')
                .eq('month', exportMonth)
                .eq('year', exportYear)
                .order('date');

            const currentSpecialDates = holidayData || [];

            // ─── FETCH WEEK SETTINGS LANGSUNG DARI DB (berdasarkan bulan export) ──
            // PENTING: Jangan pakai state weekSettings — state itu mengikuti settingsMonth
            // yang defaultnya = bulan saat ini. Saat export bulan lalu, weekSettings state
            // akan berisi data bulan ini → kolom tanggal tidak muncul / salah bulan.
            const { data: weekSettingsData, error: weekSettingsError } = await supabase
                .from('attendance_week_settings')
                .select('id, month, year, week_number, start_date, end_date, is_active')
                .eq('month', exportMonth)
                .eq('year', exportYear)
                .order('week_number');

            if (weekSettingsError) {
            }

            const exportWeekSettings: WeekSetting[] = weekSettingsData || [];

            if (exportWeekSettings.length === 0) {
                toast.error(`Tidak ada pengaturan minggu untuk bulan ${exportMonth}/${exportYear}. Silakan atur di menu Pengaturan terlebih dahulu.`);
                return;
            }

            // ─── FETCH PAYMENT RATES LANGSUNG DARI DB (berdasarkan bulan export) ──
            // Sama seperti weekSettings, paymentRates state bisa berisi data bulan lain.
            const { data: paymentRatesData } = await supabase
                .from('attendance_payment_rates')
                .select('id, lecturer_type, rate, effective_month, effective_year')
                .eq('effective_month', exportMonth)
                .eq('effective_year', exportYear);

            const exportPaymentRates: PaymentRate[] = paymentRatesData || [];

            // ─── FETCH SEMUA VERIFIED RECORDS LANGSUNG DARI DB (PAGINATION DENGAN SAFETY GUARD) ───
            // PENTING: attendanceRecords state bisa terpotong di 1000 baris (Supabase default).
            // Jika total data bulan ini > 1000 dan sort=DESC, data tgl 1-8 tidak masuk state.
            // Solusi: fetch ulang semua data langsung dari DB dengan loop range() & batas aman MAX_EXPORT_PAGES.
            toast.loading('Mengambil semua data presensi...', { id: 'export-fetch-toast' });
            const EXPORT_PAGE_SIZE = 1000;
            const MAX_EXPORT_PAGES = 50; // Safety guard: maksimal 50,000 baris
            let allVerifiedRecordsRaw: any[] = [];
            let exportPage = 0;
            let exportHasMore = true;

            while (exportHasMore && exportPage < MAX_EXPORT_PAGES) {
                const exportFrom = exportPage * EXPORT_PAGE_SIZE;
                const exportTo = exportFrom + EXPORT_PAGE_SIZE - 1;

                const { data: pageData, error: pageError } = await supabase
                    .from('lecturer_attendance')
                    .select(`
                        id,
                        lecturer_user_id,
                        lecturer_name,
                        attendance_date,
                        attendance_time,
                        purpose,
                        purpose_description,
                        verification_status,
                        study_program_id,
                        study_program:study_programs(id, name),
                        details:lecturer_attendance_details(
                            activity_type,
                            course_name,
                            study_program_name,
                            class_group
                        )
                    `)
                    .gte('attendance_date', dateRange.start)
                    .lte('attendance_date', dateRange.end)
                    .eq('verification_status', 'verified')
                    .order('attendance_date', { ascending: true })
                    .order('attendance_time', { ascending: true })
                    .range(exportFrom, exportTo);

                if (pageError) throw pageError;

                const records = pageData || [];
                if (records.length === 0) {
                    exportHasMore = false;
                    break;
                }
                allVerifiedRecordsRaw = [...allVerifiedRecordsRaw, ...records];
                exportHasMore = records.length === EXPORT_PAGE_SIZE;
                exportPage++;
            }

            toast.dismiss('export-fetch-toast');

            // Enrich with full_name, is_homebase, & study_program_id terkini dari tabel users
            // PENTING: study_program_id dibaca dari users (bukan dari attendance record) agar selalu
            // mencerminkan homebase dosen saat ini, bukan saat presensi dibuat.
            const exportLecturerIds = [...new Set(allVerifiedRecordsRaw.map((r: any) => r.lecturer_user_id).filter(Boolean))];
            let exportHomebaseMap: Record<string, boolean> = {};
            let exportUserNameMap: Record<string, string> = {};
            let exportUserStudyProgramIdMap: Record<string, string | null> = {}; // user_id -> study_program_id terkini
            if (exportLecturerIds.length > 0) {
                const chunks = chunkArray(exportLecturerIds, 50);
                const userResults = await Promise.all(
                    chunks.map(chunk =>
                        supabase
                            .from('users')
                            .select('id, full_name, is_homebase, study_program_id')
                            .in('id', chunk)
                    )
                );
                userResults.forEach(({ data: exportUsersData, error: usersErr }) => {
                    if (usersErr) console.warn('Gagal memuat batch users untuk Excel:', usersErr);
                    if (exportUsersData) {
                        exportUsersData.forEach((u: any) => {
                            exportHomebaseMap[u.id] = u.is_homebase ?? true;
                            if (u.full_name) exportUserNameMap[u.id] = u.full_name;
                            exportUserStudyProgramIdMap[u.id] = u.study_program_id || null;
                        });
                    }
                });
            }

            // verifiedRecords = sumber data utama export (fresh dari DB, sudah di-enrich dengan data users terkini)
            const verifiedRecords = allVerifiedRecordsRaw.map((r: any) => ({
                ...r,
                lecturer_name: (r.lecturer_user_id && exportUserNameMap[r.lecturer_user_id]) ? exportUserNameMap[r.lecturer_user_id] : r.lecturer_name,
                is_homebase: exportHomebaseMap[r.lecturer_user_id] ?? true
            }));

            if (verifiedRecords.length === 0) {
                toast.error('Tidak ada data terverifikasi untuk diekspor');
                return;
            }

            // 🔍 DEBUG: Comprehensive logging

            const workbook = new ExcelJS.Workbook();
            const worksheet = workbook.addWorksheet('Rekap Kehadiran');


            // --- DATA PREPARATION ---
            // Helper to get day abbreviation
            const getDayAbbr = (dayName: string): string => {
                const abbrs: Record<string, string> = {
                    'senin': 'SN', 'selasa': 'SL', 'rabu': 'R', 'kamis': 'K', 'jumat': 'J',
                    'monday': 'SN', 'tuesday': 'SL', 'wednesday': 'R', 'thursday': 'K', 'friday': 'J'
                };
                return abbrs[dayName.toLowerCase()] || '';
            };

            // Helper to get Roman numeral
            const toRoman = (num: number): string => {
                const romans = ['I', 'II', 'III', 'IV', 'V', 'VI'];
                return romans[num - 1] || num.toString();
            };

            // Sort week settings — gunakan data dari DB langsung (exportWeekSettings)
            const sortedWeeks = [...exportWeekSettings].sort((a, b) => a.week_number - b.week_number);

            // If no weeks defined, create a default structure (not ideal but fallback)
            // But user said "Based on Finance Settings", so we rely on sortedWeeks being populated.


            const lecturerMap = new Map<string, {
                name: string;
                prodiSet: Set<string>; // For Homebase (User's prodi)
                teachingProdisSet: Set<string>; // For Teaching Prodi (From Details)
                is_homebase: boolean;
                dates: string[];
                lecturer_user_id: string | null;
            }>();

            verifiedRecords.forEach(r => {
                // ─── PERBAIKAN: Gunakan lecturer_user_id sebagai key utama ───
                // Sebelumnya memakai lecturer_name → menyebabkan dosen yang sama
                // bisa muncul 2x jika namanya sedikit berbeda (spasi, gelar, kapital).
                // Prioritas: lecturer_user_id → normalisasi nama (trim + lowercase)
                const normalizedName = (r.lecturer_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
                const key = r.lecturer_user_id
                    ? `uid_${r.lecturer_user_id}`
                    : `name_${normalizedName}`;

                // ─── PERBAIKAN HOMEBASE: Baca prodi dari tabel users (data terkini), ───
                // bukan dari study_program yang tersimpan di tabel presensi.
                // Ini mencegah tampilnya prodi lama jika dosen sudah pindah homebase.
                const currentStudyProgramId = r.lecturer_user_id
                    ? exportUserStudyProgramIdMap[r.lecturer_user_id]
                    : null;
                const currentStudyProgram = currentStudyProgramId
                    ? studyPrograms.find(sp => sp.id === currentStudyProgramId)
                    : null;
                const homebaseProdiName = currentStudyProgram?.name || r.study_program?.name || '-';

                if (!lecturerMap.has(key)) {
                    lecturerMap.set(key, {
                        name: r.lecturer_name,
                        prodiSet: new Set([homebaseProdiName]),
                        teachingProdisSet: new Set(), // Init empty
                        is_homebase: r.is_homebase ?? true,
                        dates: [],
                        lecturer_user_id: r.lecturer_user_id || null
                    });
                } else {
                    const existing = lecturerMap.get(key)!;
                    // Selalu gunakan prodi terkini (bukan akumulasi dari presensi lama)
                    if (currentStudyProgram?.name) {
                        existing.prodiSet = new Set([currentStudyProgram.name]);
                    } else {
                        existing.prodiSet.add(homebaseProdiName);
                    }
                    // Jika sebelumnya key pakai nama (belum ada ID), update ID-nya
                    if (!existing.lecturer_user_id && r.lecturer_user_id) {
                        existing.lecturer_user_id = r.lecturer_user_id;
                    }
                }

                // Collect Teaching Prodis from details
                if (r.details && r.details.length > 0) {
                    r.details.forEach(d => {
                        if (d.study_program_name) {
                            lecturerMap.get(key)!.teachingProdisSet.add(d.study_program_name);
                        }
                    });
                }

                // Deduplikasi tanggal: jangan push tanggal yang sudah ada
                const existingDates = lecturerMap.get(key)!.dates;
                if (!existingDates.includes(r.attendance_date)) {
                    existingDates.push(r.attendance_date);
                }
            });

            // Helper: Calculate paid attendance per week
            // maxPerWeek: dari global settings (3 untuk HBV, 2 untuk NHBV)
            const calculatePaidAttendancePerWeek = (dates: string[], weeks: WeekSetting[], maxPerWeek: number): {
                paidDatesPerWeek: Map<number, string[]>;  // weekNumber -> paid dates
                unpaidDates: string[];  // dates beyond maxPerWeek per week
                totalPaidDays: number;
            } => {
                const paidDatesPerWeek = new Map<number, string[]>();
                const unpaidDates: string[] = [];
                let totalPaidDays = 0;

                // Initialize weeks
                weeks.forEach(w => paidDatesPerWeek.set(w.week_number, []));

                // Sort dates chronologically
                const sortedDates = [...dates].sort();

                sortedDates.forEach(dateStr => {
                    const date = new Date(dateStr);

                    // Find which week this date belongs to
                    const weekIdx = weeks.findIndex(w => {
                        const start = new Date(w.start_date);
                        const end = new Date(w.end_date);
                        start.setHours(0, 0, 0, 0);
                        end.setHours(23, 59, 59, 999);
                        const d = new Date(date);
                        d.setHours(12, 0, 0, 0);
                        return d >= start && d <= end;
                    });

                    if (weekIdx !== -1) {
                        const week = weeks[weekIdx];
                        const weekDates = paidDatesPerWeek.get(week.week_number) || [];

                        if (weekDates.length < maxPerWeek) {
                            // Masih dalam batas maxPerWeek — dihitung bayar
                            weekDates.push(dateStr);
                            paidDatesPerWeek.set(week.week_number, weekDates);
                            totalPaidDays++;
                        } else {
                            // Melebihi batas — tidak dibayar (tapi tetap tercatat / ditandai merah)
                            unpaidDates.push(dateStr);
                        }
                    }
                });

                return { paidDatesPerWeek, unpaidDates, totalPaidDays };
            };

            // Gunakan payment rates dari DB (exportPaymentRates), fallback ke state jika kosong
            const hbvRate = exportPaymentRates.find(r => r.lecturer_type === 'HBV')?.rate
                ?? paymentRates.find(r => r.lecturer_type === 'HBV')?.rate
                ?? 75000;
            const nhbvRate = exportPaymentRates.find(r => r.lecturer_type === 'NHBV')?.rate
                ?? paymentRates.find(r => r.lecturer_type === 'NHBV')?.rate
                ?? 75000;

            // --- HEADER CONSTRUCTION ---

            // Row 1: Title
            // Merge A1 to end column. Calculate end column index.
            // Cols: NO(1) + NAMA(2) + HOMEBASE(3) + PRODI(4) + (Weeks * 5) + KET + JML + SATUAN + JML + JADWAL(5)
            // Fixed cols count = 4 (Start) + 4 (Stats) + 5 (Schedule) = 13
            // Total width = 13 + (Weeks * 5)
            const totalWidth = 13 + ((sortedWeeks.length || 3) * 5);

            worksheet.mergeCells(1, 1, 1, totalWidth);
            const titleRow = worksheet.getRow(1);
            titleRow.getCell(1).value = 'PENERIMAAN TRANSPORT MENGAJAR DOSEN FAKULTAS VOKASI UNY';
            titleRow.getCell(1).font = { bold: true, size: 14 };
            titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };

            // Row 2: Subtitle
            worksheet.mergeCells(2, 1, 2, totalWidth);
            const subtitleRow = worksheet.getRow(2);
            subtitleRow.getCell(1).value = `KEHADIRAN BULAN ${dateRange.start ? format(new Date(dateRange.start), 'MMMM yyyy', { locale: (window as any).dateFnsLocaleID || localeId }).toUpperCase() : ''}`;
            subtitleRow.getCell(1).font = { bold: true, size: 12 };
            subtitleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };

            // Row 3-4: Headers
            const headerRow3 = worksheet.getRow(3);

            // Fixed Headers
            worksheet.mergeCells(3, 1, 4, 1); // NO
            headerRow3.getCell(1).value = 'NO';
            worksheet.getColumn(1).width = 5;

            worksheet.mergeCells(3, 2, 4, 2); // NAMA DOSEN
            headerRow3.getCell(2).value = 'NAMA DOSEN';
            worksheet.getColumn(2).width = 35;

            worksheet.mergeCells(3, 3, 4, 3); // HOMEBASE
            headerRow3.getCell(3).value = 'HOMEBASE'; // New Column
            worksheet.getColumn(3).width = 10;

            worksheet.mergeCells(3, 4, 4, 4); // PRODI
            headerRow3.getCell(4).value = 'PRODI'; // Shifted Column
            worksheet.getColumn(4).width = 25;

            // Date Columns (Weeks)
            let colCursor = 5; // Start after PRODI
            const holidayCols = new Set<number>();

            sortedWeeks.forEach(week => {
                const weekLabel = toRoman(week.week_number);
                worksheet.mergeCells(3, colCursor, 3, colCursor + 4);
                headerRow3.getCell(colCursor).value = weekLabel; // Week Num (I, II, III...)

                // Days headers (Strict Mon-Fri Alignment)
                const weekStart = new Date(week.start_date);
                const weekEnd = new Date(week.end_date);
                weekStart.setHours(0, 0, 0, 0);
                weekEnd.setHours(23, 59, 59, 999);

                for (let dayOffset = 0; dayOffset < 5; dayOffset++) {
                    // dayOffset 0 = Monday, ..., 4 = Friday
                    const targetDay = dayOffset + 1; // 1=Mon, 5=Fri (JS GetDay)

                    let matchedDate: Date | null = null;

                    // Find the date in range [start, end] that matches targetDay
                    const temp = new Date(weekStart);
                    // Safety break to prevent infinite loop
                    let safety = 0;
                    while (temp <= weekEnd && safety < 14) {
                        if (temp.getDay() === targetDay) {
                            matchedDate = new Date(temp);
                            break;
                        }
                        temp.setDate(temp.getDate() + 1);
                        safety++;
                    }

                    const cell = worksheet.getRow(4).getCell(colCursor + dayOffset);

                    if (matchedDate) {
                        cell.value = matchedDate.getDate(); // Show Date (e.g. 1, 2, 12...)

                        // Check Holiday
                        const dateStr = format(matchedDate, 'yyyy-MM-dd');
                        const isHoliday = currentSpecialDates.some(sd => sd.date === dateStr);

                        if (isHoliday) {
                            holidayCols.add(colCursor + dayOffset);
                            // Highlight Header Yellow
                            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
                        }
                    } else {
                        cell.value = '';
                    }

                    cell.alignment = { horizontal: 'center' };
                }

                colCursor += 5;
            });

            // Debug: Log holiday columns

            // Stats Columns
            const statsStartCol = colCursor;

            worksheet.mergeCells(3, statsStartCol, 4, statsStartCol);
            headerRow3.getCell(statsStartCol).value = 'KET';
            worksheet.getColumn(statsStartCol).width = 8;

            worksheet.mergeCells(3, statsStartCol + 1, 4, statsStartCol + 1);
            headerRow3.getCell(statsStartCol + 1).value = 'JML DBY';  // Jumlah Dibayar (bukan total hadir)
            worksheet.getColumn(statsStartCol + 1).width = 8;

            worksheet.mergeCells(3, statsStartCol + 2, 4, statsStartCol + 2);
            headerRow3.getCell(statsStartCol + 2).value = 'SATUAN';
            worksheet.getColumn(statsStartCol + 2).width = 12;

            worksheet.mergeCells(3, statsStartCol + 3, 4, statsStartCol + 3);
            headerRow3.getCell(statsStartCol + 3).value = 'JUMLAH';
            worksheet.getColumn(statsStartCol + 3).width = 15;

            // Schedule Columns
            const scheduleStartCol = statsStartCol + 4;
            worksheet.mergeCells(3, scheduleStartCol, 3, scheduleStartCol + 4);
            headerRow3.getCell(scheduleStartCol).value = 'JADWAL';

            ['SN', 'SL', 'R', 'K', 'J'].forEach((day, i) => {
                worksheet.getRow(4).getCell(scheduleStartCol + i).value = day;
                worksheet.getColumn(scheduleStartCol + i).width = 4;
            });

            // Styling
            const headerRow4 = worksheet.getRow(4);
            [headerRow3, headerRow4].forEach(row => {
                row.font = { bold: true };
                row.alignment = { vertical: 'middle', horizontal: 'center' };
                row.eachCell((cell) => {
                    cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E0E0' } };
                });
            });

            // --- DATA ROWS ---
            let rowIndex = 5;
            let counter = 1;

            lecturerMap.forEach((lecturer) => {
                const row = worksheet.getRow(rowIndex);

                // Tentukan batas maksimal per minggu berdasarkan tipe dosen
                // Nilai diambil langsung dari database (bukan state)
                const maxPerWeek = lecturer.is_homebase ? maxWeeklyHBV : maxWeeklyNHBV;

                // Calculate paid vs unpaid dates berdasarkan maxPerWeek dosen ini
                const { paidDatesPerWeek, unpaidDates, totalPaidDays } = calculatePaidAttendancePerWeek(
                    lecturer.dates,
                    sortedWeeks,
                    maxPerWeek
                );
                const unpaidDatesSet = new Set(unpaidDates);

                // Debug logging for first few lecturers
                if (counter <= 3) {
                }

                // Process Study Programs

                // 1. HOMEBASE: From User's Study Program (prodiSet) - Code
                const homebaseNames = Array.from(lecturer.prodiSet).filter(Boolean);
                const homebaseCodes = homebaseNames.map(name => {
                    const sp = studyPrograms.find(s => s.name === name);
                    return sp?.code || '-';
                });
                const homebaseDisplay = homebaseCodes.length > 0 ? homebaseCodes[0] : '-'; // Primary homebase

                // 2. PRODI: From Teaching Details (teachingProdisSet)
                let teachingProdiNames = Array.from(lecturer.teachingProdisSet).filter(Boolean);

                // FALLBACK: If no teaching prodi found in details (e.g. old records), try matching with Schedule
                if (teachingProdiNames.length === 0) {

                    // Match lecturer to schedules
                    let schedulesForProdi: LectureSchedule[] = [];
                    const sanitizeName = (name: string) => name ? name.toLowerCase().replace(/[^a-z0-9]/g, '') : '';

                    if (lecturer.lecturer_user_id) {
                        schedulesForProdi = lectureSchedules.filter(s => s.lecturer_user_id === lecturer.lecturer_user_id);
                    }

                    if (schedulesForProdi.length === 0) {
                        const cleanTargetName = sanitizeName(lecturer.name);
                        schedulesForProdi = lectureSchedules.filter(s => {
                            if (!s.lecturer) return false;
                            const cleanScheduleName = sanitizeName(s.lecturer);
                            return cleanScheduleName === cleanTargetName ||
                                cleanScheduleName.includes(cleanTargetName) ||
                                cleanTargetName.includes(cleanScheduleName);
                        });
                    }

                    // Extract unique subjects
                    const scheduleProdis = new Set<string>();
                    schedulesForProdi.forEach(s => {
                        if (s.subject_study) scheduleProdis.add(s.subject_study);
                    });

                    if (scheduleProdis.size > 0) {
                        teachingProdiNames = Array.from(scheduleProdis);
                    }
                }

                const prodiDisplay = teachingProdiNames.length > 0
                    ? teachingProdiNames.join('; ')
                    : '-';

                // Fixed start columns
                row.getCell(1).value = counter++;
                row.getCell(2).value = lecturer.name;
                row.getCell(3).value = homebaseDisplay; // HOMEBASE (Code)
                row.getCell(4).value = prodiDisplay;    // PRODI (Teaching Names joined)

                // Dynamic Week Columns
                // Col Index = 5 (Start) + (WeekIndex * 5) + (DayOfWeek 0-4)

                // 1. First, apply Holiday Highlights (Yellow) to this row for ALL holiday columns
                holidayCols.forEach(colIdx => {
                    const cell = row.getCell(colIdx);
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
                });

                // 2. Fill Attendance Data & Apply Red for Unpaid
                lecturer.dates.forEach(dateStr => {
                    const date = new Date(dateStr);
                    const dayOfWeek = date.getDay(); // 0-6
                    if (dayOfWeek === 0 || dayOfWeek === 6) return; // Skip weekends

                    const dayIndex = dayOfWeek - 1; // 0=Mon, 4=Fri

                    // Find which configured week this date belongs to
                    const weekIdx = sortedWeeks.findIndex(w => {
                        const start = new Date(w.start_date);
                        const end = new Date(w.end_date);
                        start.setHours(0, 0, 0, 0);
                        end.setHours(23, 59, 59, 999);
                        const d = new Date(date);
                        d.setHours(12, 0, 0, 0);
                        return d >= start && d <= end;
                    });

                    if (weekIdx !== -1 && dayIndex >= 0 && dayIndex <= 4) {
                        const colIdx = 5 + (weekIdx * 5) + dayIndex; // Start at 5 now
                        const dayAbbrs = ['SN', 'SL', 'R', 'K', 'J'];

                        const cell = row.getCell(colIdx);
                        cell.value = dayAbbrs[dayIndex];
                        cell.alignment = { horizontal: 'center' };

                        if (unpaidDatesSet.has(dateStr)) {
                            // Highlight RED for unpaid (>3 per week) - Overwrites Yellow if collision
                            cell.font = { color: { argb: 'FFFFFFFF' }, bold: true }; // White text
                            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } }; // Red Fill
                        } else {
                            // Paid (Normal)
                            // If it matches a holiday column (Yellow), do we keep it Yellow or make it White?
                            // User request: "maksimal 3 kali seminggu lebih dari itu tidak dihitung tapi tetap di tulis beri higligh merah"
                            // User request: "beri highlight kuning pada tanggal yang libur"
                            // If attendance is on a holiday (and paid <= 3), let's keep it Yellow to show it's a holiday attendance?
                            // OR reset to white to show "Valid Attendance"?
                            // Typically, "Holiday" highlight is mainly for empty cells to show why it's empty.
                            // If there is attendance, usually the attendance status (Paid/Unpaid) is more important.
                            // BUT, let's keep Yellow if it's holiday to be safe, unless unpaid red overrides.

                            // If cell.fill is ALREADY yellow (from step 1), we don't change it to white.
                            // But Font color should be black.
                            if (!holidayCols.has(colIdx)) {
                                // Reset to white/clean if NOT a holiday
                                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
                            }
                            cell.font = { color: { argb: 'FF000000' } }; // Black text
                        }
                    }
                });

                // Highlight Holiday Columns in this row — HANYA ubah warna background
                // JANGAN set cell.value = '' karena akan menimpa data presensi yang sudah ditulis!
                holidayCols.forEach(colIdx => {
                    const cell = row.getCell(colIdx);
                    // Hanya warnai kuning jika sel KOSONG (tidak ada presensi di hari libur ini)
                    if (!cell.value) {
                        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
                    }
                    // Jika ada presensi di hari libur, biarkan warna merah/hitam dari langkah sebelumnya
                });

                // End Stats Columns
                const statsColsStart = 5 + (sortedWeeks.length * 5); // Start after dates

                const ket = lecturer.is_homebase ? 'HBV' : 'NHBV';
                row.getCell(statsColsStart).value = ket;

                // JML HDR - Hanya tampilkan hari yang DIBAYAR (bukan total semua kehadiran)
                // Hari merah (melebihi batas) tidak dihitung di sini agar sesuai rumus: JML × SATUAN = JUMLAH
                row.getCell(statsColsStart + 1).value = totalPaidDays;

                // Tambahkan catatan jika ada hari yang di-skip (merah / tidak dibayar)
                if (unpaidDates.length > 0) {
                    row.getCell(statsColsStart + 1).note = `Total hadir: ${lecturer.dates.length} hari\nDibayar: ${totalPaidDays} hari\nMerah (tidak dibayar): ${unpaidDates.length} hari (maks ${maxPerWeek}x/minggu — ${lecturer.is_homebase ? 'HBV' : 'NHBV'})`;
                }

                const rate = lecturer.is_homebase ? hbvRate : nhbvRate;
                row.getCell(statsColsStart + 2).value = rate;
                row.getCell(statsColsStart + 2).numFmt = '#,##0';

                // JUMLAH - hanya hari yang DIBAYAR × rate (konsisten dengan JML HDR di atas)
                const totalPayment = totalPaidDays * rate;
                row.getCell(statsColsStart + 3).value = totalPayment;
                row.getCell(statsColsStart + 3).numFmt = '#,##0';

                // Catatan ringkasan pembayaran
                if (unpaidDates.length > 0) {
                    row.getCell(statsColsStart + 3).note = `${totalPaidDays} hari × Rp ${rate.toLocaleString('id-ID')} = Rp ${totalPayment.toLocaleString('id-ID')}\n(${unpaidDates.length} hari merah tidak dihitung)`;
                }

                // JADWAL Columns - Robust name matching
                const scheduleColStart = statsColsStart + 4;

                // ... (Schedule matching logic remains same) ...
                // Re-using the logic block below but adjusting column indices in the final write loop

                let schedules: LectureSchedule[] = [];
                const sanitizeName = (name: string) => name ? name.toLowerCase().replace(/[^a-z0-9]/g, '') : '';

                if (lecturer.lecturer_user_id) {
                    schedules = lectureSchedules.filter(s => s.lecturer_user_id === lecturer.lecturer_user_id);
                }

                if (schedules.length === 0) {
                    const cleanTargetName = sanitizeName(lecturer.name);
                    schedules = lectureSchedules.filter(s => {
                        if (!s.lecturer) return false;
                        const cleanScheduleName = sanitizeName(s.lecturer);
                        return cleanScheduleName === cleanTargetName ||
                            cleanScheduleName.includes(cleanTargetName) ||
                            cleanTargetName.includes(cleanScheduleName);
                    });
                }

                const scheduleDays = new Set(schedules.map(s => getDayAbbr(s.day || '')));

                ['SN', 'SL', 'R', 'K', 'J'].forEach((day, idx) => {
                    if (scheduleDays.has(day)) {
                        row.getCell(scheduleColStart + idx).value = day;
                        row.getCell(scheduleColStart + idx).alignment = { horizontal: 'center' };
                    }
                });

                // Style the row
                const totalCols = scheduleColStart + 5;
                for (let c = 1; c < totalCols; c++) {
                    const cell = row.getCell(c);
                    cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
                    if (c === 2 || c === 4) { // Name and PRODI (Name) left aligned
                        cell.alignment = { vertical: 'middle', horizontal: 'left' };
                    } else if (!cell.alignment) {
                        cell.alignment = { vertical: 'middle', horizontal: 'center' };
                    }
                }

                rowIndex++;
            });

            // --- FOOTER & SIGNATURE ---
            const lastRowIdx = rowIndex;
            // Re-calculate statsStartCol safely based on new layout
            // Start Col for dates is 5.
            const footStatsStartCol = 5 + (sortedWeeks.length * 5);

            // Grand Total Row
            worksheet.mergeCells(lastRowIdx, 1, lastRowIdx, footStatsStartCol + 2); // Merge from A to SATUAN column
            const totalLabelCell = worksheet.getCell(lastRowIdx, 1);
            totalLabelCell.value = 'JUMLAH';
            totalLabelCell.font = { bold: true };
            totalLabelCell.alignment = { vertical: 'middle', horizontal: 'center' };

            // Calculate Grand Total Sum (berdasarkan maxPerWeek tiap tipe dosen)
            let totalAmount = 0;
            let totalPaidDaysAll = 0;
            let totalUnpaidDaysAll = 0;

            lecturerMap.forEach(l => {
                // Tiap dosen punya batas berbeda: HBV/NHBV dari DB
                const maxPerWeekL = l.is_homebase ? maxWeeklyHBV : maxWeeklyNHBV;

                const { totalPaidDays: paidDays, unpaidDates } = calculatePaidAttendancePerWeek(
                    l.dates,
                    sortedWeeks,
                    maxPerWeekL
                );
                const rate = l.is_homebase ? hbvRate : nhbvRate;
                totalAmount += paidDays * rate;
                totalPaidDaysAll += paidDays;
                totalUnpaidDaysAll += unpaidDates.length;
            });

            // Log ringkasan
            if (totalUnpaidDaysAll > 0) {
            }

            const totalValueCell = worksheet.getCell(lastRowIdx, footStatsStartCol + 3);
            totalValueCell.value = totalAmount;
            totalValueCell.numFmt = '#,##0';
            totalValueCell.font = { bold: true };
            totalValueCell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };

            // Apply border to the merged label cell too
            // Note: In ExcelJS, styling a merged cell requires styling the top-left cell mainly, 
            // but sometimes borders need careful handling. The mergeCells above works, 
            // we just need to ensure the right border is drawn at the end of the merge? 
            // ExcelJS handles borders on merged cells if set on the master cell usually.
            totalLabelCell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };

            // Signature Block
            // Per screenshot: "Menyetujui:", "Dekan Fakultas Vokasi", Name "Prof. Dr. Komarudin, S.Pd., M.A.", "NIP..."
            // Placed aligned to the right side, maybe 3-4 rows below Grand Total.

            const signStartRow = lastRowIdx + 2;
            // Align signature block to the right side of the sheet (near JUMLAH column)
            // Let's use the stats columns area for the signature.
            const signCol = footStatsStartCol + 1; // Align roughly with stats area

            worksheet.getCell(signStartRow, signCol).value = 'Menyetujui:';
            worksheet.getCell(signStartRow + 1, signCol).value = 'Dekan Fakultas Vokasi';
            worksheet.getCell(signStartRow + 1, signCol).font = { bold: true };

            const nameRow = signStartRow + 5; // Space for signature
            worksheet.getCell(nameRow, signCol).value = 'Prof. Dr. Komarudin, S.Pd., M.A.';
            worksheet.getCell(nameRow, signCol).font = { bold: true, underline: true };

            worksheet.getCell(nameRow + 1, signCol).value = 'NIP. 197409282003121002'; // From screenshot

            // Column Widths
            worksheet.getColumn(1).width = 5;  // NO
            worksheet.getColumn(2).width = 30; // NAMA
            worksheet.getColumn(3).width = 10; // HOMEBASE (Code)
            worksheet.getColumn(4).width = 25; // PRODI (Name)

            // Week Cols start at 5
            for (let i = 0; i < sortedWeeks.length * 5; i++) {
                worksheet.getColumn(5 + i).width = 4;
            }
            // Stats Cols
            worksheet.getColumn(footStatsStartCol).width = 8;     // KET
            worksheet.getColumn(footStatsStartCol + 1).width = 8; // JML HDR
            worksheet.getColumn(footStatsStartCol + 2).width = 12; // SATUAN
            worksheet.getColumn(footStatsStartCol + 3).width = 15; // JUMLAH
            // Schedule Cols
            for (let i = 0; i < 5; i++) {
                worksheet.getColumn(footStatsStartCol + 4 + i).width = 4;
            }

            // Write File
            const buffer = await workbook.xlsx.writeBuffer();

            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const filename = `Rekap_Kehadiran_Vokasi_${format(new Date(), 'yyyy-MM-dd')}.xlsx`;

            saveAs(blob, filename);

            toast.success('Excel berhasil dibuat dan diunduh');
        } catch (error: any) {
            toast.dismiss('export-fetch-toast');
            if (error?.code === '57014') {
                toast.error('Query database timeout (57014) saat ekspor Excel. Coba persempit rentang tanggal.');
            } else {
                toast.error('Gagal membuat file Excel: ' + (error?.message || 'Terjadi kesalahan sistem'));
            }
        }
    };

    // Filtered records for display
    const filteredRecords = useMemo(() => {
        if (!searchTerm.trim()) return attendanceRecords;
        const search = searchTerm.toLowerCase();
        return attendanceRecords.filter(r =>
            r.lecturer_name.toLowerCase().includes(search)
        );
    }, [attendanceRecords, searchTerm]);

    // Paginated records
    const totalPages = Math.ceil(filteredRecords.length / rowsPerPage);
    const paginatedRecords = filteredRecords.slice(
        (currentPage - 1) * rowsPerPage,
        currentPage * rowsPerPage
    );

    // Access check
    if (!profile || (profile.role !== 'finance' && profile.role !== 'super_admin')) {
        return (
            <div className="flex items-center justify-center h-64">
                <div className="text-center">
                    <AlertCircle className="h-16 w-16 text-red-500 mx-auto mb-4" />
                    <h3 className="text-xl font-semibold text-gray-900 mb-2">Akses Ditolak</h3>
                    <p className="text-gray-600">Anda tidak memiliki izin untuk mengakses halaman ini.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-gradient-to-r from-[#8C5830] via-[#A66D3F] to-[#C48A54] border border-[#DAA06D]/40 rounded-3xl p-6 text-white shadow-lg">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                        <h1 className="text-2xl md:text-3xl font-bold flex items-center gap-3 mb-2">
                            <div className="p-2 bg-white bg-opacity-20 rounded-lg backdrop-blur-sm">
                                <ClipboardCheck className="h-6 md:h-8 w-6 md:w-8" />
                            </div>
                            <span>{getText('Attendance Management', 'Manajemen Presensi')}</span>
                        </h1>
                        <p className="text-sm md:text-lg opacity-90">
                            {getText('Verify and recap lecturer attendance', 'Verifikasi dan rekap kehadiran dosen')}
                        </p>
                    </div>
                    {stats && (
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                            <div className="bg-white/20 backdrop-blur-sm rounded-lg p-3">
                                <div className="text-2xl font-bold">{stats.total}</div>
                                <div className="text-xs opacity-80">Total</div>
                            </div>
                            <div className="bg-white/20 backdrop-blur-sm rounded-lg p-3">
                                <div className="text-2xl font-bold">{stats.verified}</div>
                                <div className="text-xs opacity-80">Terverifikasi</div>
                            </div>
                            <div className="bg-white/20 backdrop-blur-sm rounded-lg p-3">
                                <div className="text-2xl font-bold">{stats.pending}</div>
                                <div className="text-xs opacity-80">Menunggu</div>
                            </div>
                            <div className="bg-white/20 backdrop-blur-sm rounded-lg p-3">
                                <div className="text-2xl font-bold">{stats.rejected}</div>
                                <div className="text-xs opacity-80">Ditolak</div>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Tabs */}
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-1">
                <div className="flex">
                    <button
                        onClick={() => setActiveTab('verification')}
                        className={`flex-1 py-3 px-4 rounded-lg font-medium transition-all flex items-center justify-center gap-2 ${activeTab === 'verification' ? 'bg-blue-600 text-white shadow-md' : 'text-gray-600 hover:bg-gray-50'}`}
                    >
                        <ClipboardCheck className="w-4 h-4" />
                        {getText('Verification', 'Verifikasi')}
                    </button>
                    <button
                        onClick={() => setActiveTab('recap')}
                        className={`flex-1 py-3 px-4 rounded-lg font-medium transition-all flex items-center justify-center gap-2 ${activeTab === 'recap' ? 'bg-blue-600 text-white shadow-md' : 'text-gray-600 hover:bg-gray-50'}`}
                    >
                        <BarChart3 className="w-4 h-4" />
                        {getText('Recap', 'Rekap')}
                    </button>
                    <button
                        onClick={() => setActiveTab('reports')}
                        className={`flex-1 py-3 px-4 rounded-lg font-medium transition-all flex items-center justify-center gap-2 ${activeTab === 'reports' ? 'bg-blue-600 text-white shadow-md' : 'text-gray-600 hover:bg-gray-50'}`}
                    >
                        <FileText className="w-4 h-4" />
                        {getText('Reports', 'Laporan')}
                    </button>
                    <button
                        onClick={() => setShowSettingsModal(true)}
                        className="py-3 px-4 rounded-lg font-medium transition-all flex items-center justify-center gap-2 text-gray-600 hover:bg-gray-50"
                    >
                        <Settings className="w-4 h-4" />
                        {getText('Settings', 'Pengaturan')}
                    </button>
                </div>
            </div>

            {/* Filters */}
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                    {/* Date Range */}
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">{getText('Start Date', 'Tanggal Mulai')}</label>
                        <input
                            type="date"
                            value={dateRange.start}
                            onChange={(e) => setDateRange(prev => ({ ...prev, start: e.target.value }))}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">{getText('End Date', 'Tanggal Akhir')}</label>
                        <input
                            type="date"
                            value={dateRange.end}
                            onChange={(e) => setDateRange(prev => ({ ...prev, end: e.target.value }))}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                        />
                    </div>

                    {/* Study Program Filter */}
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">{getText('Study Program', 'Program Studi')}</label>
                        <select
                            value={studyProgramFilter}
                            onChange={(e) => setStudyProgramFilter(e.target.value)}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                        >
                            <option value="all">{getText('All Study Programs', 'Semua Program Studi')}</option>
                            <option value="non_homebase" className="bg-orange-100 text-orange-800">🏠 {getText('Non Homebase Lecturers', 'Dosen Non Homebase')}</option>
                            {studyPrograms.map(sp => (
                                <option key={sp.id} value={sp.id}>{sp.name}</option>
                            ))}
                        </select>
                    </div>

                    {/* Status Filter */}
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">{getText('Status', 'Status')}</label>
                        <select
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value as any)}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                        >
                            <option value="all">{getText('All Status', 'Semua Status')}</option>
                            <option value="pending">{getText('Pending', 'Menunggu')}</option>
                            <option value="verified">{getText('Verified', 'Terverifikasi')}</option>
                            <option value="rejected">{getText('Rejected', 'Ditolak')}</option>
                        </select>
                    </div>

                    {/* Campus Filter */}
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">{getText('Campus', 'Kampus')}</label>
                        <select
                            value={campusFilter}
                            onChange={(e) => setCampusFilter(e.target.value)}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                        >
                            <option value="all">{getText('All Campuses', 'Semua Kampus')}</option>
                            {campuses.map(campus => (
                                <option key={campus.id} value={campus.id}>
                                    {campus.name}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>

                {/* Search */}
                <div className="mt-4 flex flex-col sm:flex-row gap-4">
                    <div className="relative flex-1">
                        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                        <input
                            type="text"
                            placeholder={getText('Search by lecturer name...', 'Cari nama dosen...')}
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                        />
                    </div>
                    <div className="flex gap-2">
                        <button
                            onClick={() => setShowManualAttendanceModal(true)}
                            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2"
                        >
                            <UserPlus className="w-4 h-4" />
                            {getText('Add Attendance', 'Tambah Presensi')}
                        </button>
                        <button
                            onClick={fetchAttendanceRecords}
                            className="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors flex items-center gap-2"
                        >
                            <RefreshCw className="w-4 h-4" />
                            {getText('Refresh', 'Refresh')}
                        </button>
                        {activeTab !== 'verification' && (
                            <>
                                <button
                                    onClick={exportToPDF}
                                    className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors flex items-center gap-2"
                                >
                                    <Download className="w-4 h-4" />
                                    PDF
                                </button>
                                <button
                                    onClick={exportToExcel}
                                    className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors flex items-center gap-2"
                                >
                                    <FileSpreadsheet className="w-4 h-4" />
                                    Excel
                                </button>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {/* Content based on active tab */}
            {activeTab === 'verification' && (
                <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                    {loading ? (
                        <div className="flex items-center justify-center py-12">
                            <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                        </div>
                    ) : filteredRecords.length === 0 ? (
                        <div className="text-center py-12 text-gray-500">
                            <ClipboardCheck className="w-12 h-12 mx-auto mb-3 opacity-50" />
                            <p>{getText('No attendance records found', 'Tidak ada data presensi')}</p>
                        </div>
                    ) : (
                        <>
                            <div className="overflow-x-auto">
                                <table className="min-w-full divide-y divide-gray-200">
                                    <thead className="bg-gray-50">
                                        <tr>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Foto</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Nama Dosen</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Tanggal</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Waktu</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Tujuan</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Aksi</th>
                                        </tr>
                                    </thead>
                                    <tbody className="bg-white divide-y divide-gray-200">
                                        {paginatedRecords.map((record) => (
                                            <tr key={record.id} className={`hover:bg-gray-50 ${record.is_homebase === false ? 'bg-orange-50/50' : ''}`}>
                                                <td className="px-4 py-3">
                                                    <span className="text-xs text-gray-500">
                                                        {(() => {
                                                            const scannedRoom = record.scanned_room as any;
                                                            return scannedRoom?.name
                                                                ? `📍 ${scannedRoom.name}`
                                                                : '📍 Lokasi tidak tercatat';
                                                        })()}
                                                    </span>
                                                    {/* Foto thumbnail — lazy loaded saat klik buka modal */}
                                                    <button
                                                        onClick={() => handleSelectRecord(record)}
                                                        className="w-12 h-12 bg-gray-100 rounded-lg flex items-center justify-center hover:bg-blue-50 hover:ring-2 hover:ring-blue-300 transition-all group"
                                                        title="Klik untuk lihat detail & foto"
                                                    >
                                                        <svg className="w-5 h-5 text-gray-400 group-hover:text-blue-500 transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                                                        </svg>
                                                    </button>
                                                </td>
                                                <td className="px-4 py-3">
                                                    <div className="flex items-center gap-2">
                                                        <span className="font-medium text-gray-900">{record.lecturer_name}</span>
                                                        {record.is_homebase === false && (
                                                            <span className="px-1.5 py-0.5 bg-orange-100 text-orange-700 text-[10px] font-semibold rounded-full border border-orange-200">Non HB</span>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-gray-500">{record.study_program?.name || '-'}</div>
                                                    <div className="text-xs text-gray-400 font-mono">ID: #{record.id.substring(0, 8)}</div>
                                                </td>
                                                <td className="px-4 py-3 text-sm text-gray-600">
                                                    {format(new Date(record.attendance_date), 'dd MMM yyyy', { locale: localeId })}
                                                </td>
                                                <td className="px-4 py-3 text-sm text-gray-600">
                                                    {record.attendance_time?.substring(0, 5)}
                                                </td>
                                                <td className="px-4 py-3">
                                                    <div className="flex flex-col items-start gap-1">
                                                        <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${record.purpose === 'mengajar' ? 'bg-blue-100 text-blue-800' : record.purpose === 'sidang' ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>
                                                            {record.purpose === 'mengajar' ? 'Mengajar' : record.purpose === 'sidang' ? 'Sidang' : 'Lainnya'}
                                                        </span>
                                                        {record.purpose === 'lainnya' && record.purpose_description && (
                                                            <span className="text-xs text-gray-500 italic max-w-[150px] truncate" title={record.purpose_description}>
                                                                "{record.purpose_description}"
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="px-4 py-3">
                                                    <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${record.verification_status === 'verified' ? 'bg-emerald-100 text-emerald-800' : record.verification_status === 'rejected' ? 'bg-red-100 text-red-800' : 'bg-yellow-100 text-yellow-800'}`}>
                                                        {record.verification_status === 'verified' ? 'Terverifikasi' : record.verification_status === 'rejected' ? 'Ditolak' : 'Menunggu'}
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3">
                                                    <div className="flex items-center gap-1">
                                                        <button
                                                            onClick={() => handleSelectRecord(record)}
                                                            className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                                                            title={record.verification_status === 'pending' ? "Verifikasi" : "Lihat Detail"}
                                                        >
                                                            <Eye className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            onClick={() => handleOpenEditAttendance(record)}
                                                            className="p-2 text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                                                            title="Edit Dosen"
                                                        >
                                                            <Pencil className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            onClick={() => handleDelete(record.id, record.lecturer_name)}
                                                            className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                                            title="Hapus"
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            {/* Pagination */}
                            {totalPages > 1 && (
                                <div className="flex items-center justify-between px-4 py-3 border-t border-gray-200">
                                    <div className="text-sm text-gray-500">
                                        {getText('Showing', 'Menampilkan')} {(currentPage - 1) * rowsPerPage + 1} - {Math.min(currentPage * rowsPerPage, filteredRecords.length)} {getText('of', 'dari')} {filteredRecords.length}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                            disabled={currentPage === 1}
                                            className="p-2 rounded-lg border border-gray-300 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50"
                                        >
                                            <ChevronLeft className="w-4 h-4" />
                                        </button>
                                        <span className="text-sm font-medium">{currentPage} / {totalPages}</span>
                                        <button
                                            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                            disabled={currentPage === totalPages}
                                            className="p-2 rounded-lg border border-gray-300 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50"
                                        >
                                            <ChevronRight className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
            )}

            {activeTab === 'recap' && stats && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Purpose Chart */}
                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                        <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
                            <PieChart className="w-5 h-5 text-blue-600" />
                            {getText('Attendance by Purpose', 'Kehadiran Berdasarkan Tujuan')}
                        </h3>
                        <div className="h-64">
                            <ResponsiveContainer width="100%" height="100%">
                                <RechartsPie>
                                    <Pie
                                        data={stats.byPurpose}
                                        dataKey="value"
                                        nameKey="name"
                                        cx="50%"
                                        cy="50%"
                                        outerRadius={80}
                                        label={({ name, percent }) => `${name} (${(percent * 100).toFixed(0)}%)`}
                                    >
                                        {stats.byPurpose.map((entry, index) => (
                                            <Cell key={index} fill={entry.color} />
                                        ))}
                                    </Pie>
                                    <Tooltip />
                                </RechartsPie>
                            </ResponsiveContainer>
                        </div>
                    </div>

                    {/* Study Program Chart */}
                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                        <div className="mb-4">
                            <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                                <Building className="w-5 h-5 text-blue-600" />
                                {getText('Attendance Intensity by Study Program', 'Intensitas Kehadiran per Program Studi')}
                            </h3>
                            <p className="text-xs text-gray-500 mt-0.5">
                                {getText('Normalized by daily attendance vs total lecturers in each program', 'Rasio rata-rata presensi/hari dibanding jumlah dosen prodi (%)')}
                            </p>
                        </div>
                        <div style={{ height: Math.max(256, stats.byStudyProgram.length * 40) }}>
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={stats.byStudyProgram} layout="vertical">
                                    <CartesianGrid strokeDasharray="3 3" />
                                    <XAxis type="number" unit="%" />
                                    <YAxis dataKey="name" type="category" width={120} tick={{ fontSize: 11 }} />
                                    <Tooltip
                                        content={({ active, payload }) => {
                                            if (!active || !payload?.length) return null;
                                            const item = payload[0].payload;
                                            return (
                                                <div className="bg-white border border-gray-200 rounded-lg shadow-md p-3 text-xs space-y-1">
                                                    <div className="font-semibold text-gray-900">{item.name}</div>
                                                    <div className="text-blue-600 font-bold">Intensitas: {item.intensityPct}% / hari</div>
                                                    <div className="text-gray-600">Rata-rata: {item.avgPerDay} presensi/hari ÷ {item.totalLecturers} dosen</div>
                                                    <div className="text-gray-500">Total: {item.count} presensi ({item.daysInRange} hari)</div>
                                                </div>
                                            );
                                        }}
                                    />
                                    <Bar dataKey="intensityPct" fill="#3B82F6" radius={[0, 4, 4, 0]} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>

                    {/* Lecturer Attendance Chart - Line Chart */}
                    <div className="lg:col-span-2 bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                                <Users className="w-5 h-5 text-emerald-600" />
                                {getText('Lecturer Attendance Intensity', 'Intensitas Kehadiran Dosen')}
                            </h3>
                            <div className="flex items-center gap-2">
                                <label className="text-sm text-gray-600">Program Studi:</label>
                                <select
                                    value={recapSelectedProdi}
                                    onChange={(e) => setRecapSelectedProdi(e.target.value)}
                                    className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                >
                                    <option value="">Semua (Top 10)</option>
                                    <option value="non_homebase">🏠 Dosen Non Homebase</option>
                                    {studyPrograms.map(sp => (
                                        <option key={sp.id} value={sp.id}>{sp.name}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        {lecturerChartData.length === 0 ? (
                            <div className="h-80 flex items-center justify-center text-gray-500">
                                <div className="text-center">
                                    <Users className="w-12 h-12 mx-auto mb-2 opacity-50" />
                                    <p>Tidak ada data dosen untuk program studi ini</p>
                                </div>
                            </div>
                        ) : (
                            <div className="h-80">
                                <ResponsiveContainer width="100%" height="100%">
                                    <LineChart data={lecturerChartData} margin={{ top: 20, right: 30, left: 20, bottom: 80 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                                        <XAxis
                                            dataKey="name"
                                            tick={{ fontSize: 9 }}
                                            angle={-45}
                                            textAnchor="end"
                                            height={100}
                                            tickFormatter={(value) => value.length > 12 ? value.substring(0, 12) + '...' : value}
                                        />
                                        <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                                        <Tooltip
                                            formatter={(value: number) => [`${value} kali`, 'Kehadiran']}
                                            labelFormatter={(label) => `Dosen: ${label}`}
                                            contentStyle={{ borderRadius: '8px', border: '1px solid #E5E7EB' }}
                                        />
                                        <Line
                                            type="monotone"
                                            dataKey="count"
                                            stroke="#10B981"
                                            strokeWidth={3}
                                            dot={{ fill: '#10B981', strokeWidth: 2, r: 5 }}
                                            activeDot={{ r: 8, fill: '#059669' }}
                                        />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        )}

                        <div className="mt-4 p-3 bg-gray-50 rounded-lg text-sm text-gray-600">
                            <p className="flex items-center gap-2">
                                <AlertCircle className="w-4 h-4 text-blue-500" />
                                {recapSelectedProdi
                                    ? `Menampilkan ${lecturerChartData.length} dosen dari program studi yang dipilih. Dosen dengan 0 kehadiran juga ditampilkan.`
                                    : 'Pilih program studi untuk melihat semua dosen (termasuk yang belum presensi).'}
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* Lampiran LPJ Download Section - Shown in Reports tab regardless of stats */}
            {activeTab === 'reports' && (
                <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                    <h3 className="text-lg font-semibold text-gray-900 mb-2 flex items-center gap-2">
                        <FileText className="w-5 h-5 text-blue-600" />
                        Cetak Lampiran LPJ (Per Hari)
                    </h3>
                    <p className="text-gray-600 text-sm mb-4">
                        Pilih tanggal kemudian download lampiran LPJ. Format: DAFTAR HADIR DOSEN untuk tanggal yang dipilih dengan tanda tangan.
                    </p>

                    <div className="flex flex-wrap items-end gap-4">
                        {/* Date Picker */}
                        <div className="flex-shrink-0">
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Pilih Tanggal
                            </label>
                            <input
                                type="date"
                                value={lpjDate}
                                onChange={(e) => setLpjDate(e.target.value)}
                                className="px-4 py-2 rounded-lg border border-gray-300 text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            />
                        </div>

                        {/* Download Buttons */}
                        <button
                            onClick={() => generateLPJPDF('homebase', lpjDate)}
                            className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 transition-colors flex items-center gap-2"
                        >
                            <Download className="w-4 h-4" />
                            Download LPJ (Homebase)
                        </button>
                        <button
                            onClick={() => generateLPJPDF('non_homebase', lpjDate)}
                            className="px-4 py-2 bg-orange-500 text-white rounded-lg font-medium hover:bg-orange-600 transition-colors flex items-center gap-2"
                        >
                            <Download className="w-4 h-4" />
                            Download LPJ (Non Homebase)
                        </button>
                    </div>

                    <p className="text-gray-500 text-xs mt-3">
                        📅 Tanggal terpilih: {format(new Date(lpjDate), 'EEEE, d MMMM yyyy', { locale: localeId })}
                    </p>
                </div>
            )}

            {activeTab === 'reports' && stats && (
                <div className="space-y-6">
                    {/* Summary Cards */}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                            <div className="flex items-center gap-4">
                                <div className="p-3 bg-blue-100 rounded-xl">
                                    <Users className="w-6 h-6 text-blue-600" />
                                </div>
                                <div>
                                    <div className="text-2xl font-bold text-gray-900">{stats.total}</div>
                                    <div className="text-sm text-gray-500">{getText('Total Attendance', 'Total Kehadiran')}</div>
                                </div>
                            </div>
                        </div>
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                            <div className="flex items-center gap-4">
                                <div className="p-3 bg-emerald-100 rounded-xl">
                                    <CheckCircle className="w-6 h-6 text-emerald-600" />
                                </div>
                                <div>
                                    <div className="text-2xl font-bold text-gray-900">{stats.verified}</div>
                                    <div className="text-sm text-gray-500">{getText('Verified', 'Terverifikasi')}</div>
                                </div>
                            </div>
                        </div>
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                            <div className="flex items-center gap-4">
                                <div className="p-3 bg-yellow-100 rounded-xl">
                                    <Clock className="w-6 h-6 text-yellow-600" />
                                </div>
                                <div>
                                    <div className="text-2xl font-bold text-gray-900">{stats.pending}</div>
                                    <div className="text-sm text-gray-500">{getText('Pending', 'Menunggu')}</div>
                                </div>
                            </div>
                        </div>
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                            <div className="flex items-center gap-4">
                                <div className="p-3 bg-red-100 rounded-xl">
                                    <XCircle className="w-6 h-6 text-red-600" />
                                </div>
                                <div>
                                    <div className="text-2xl font-bold text-gray-900">{stats.rejected}</div>
                                    <div className="text-sm text-gray-500">{getText('Rejected', 'Ditolak')}</div>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Study Program Breakdown with Lecturer Details */}
                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                        <div className="p-4 border-b border-gray-200">
                            <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                                <TrendingUp className="w-5 h-5 text-blue-600" />
                                {getText('Breakdown by Study Program', 'Rincian Per Program Studi & Dosen')}
                            </h3>
                            <p className="text-sm text-gray-500 mt-1">Klik program studi untuk melihat detail kehadiran per dosen</p>
                        </div>
                        <div className="divide-y divide-gray-200">
                            {stats.byStudyProgram.map((sp, index) => {
                                const isExpanded = expandedPrograms.has(sp.name);
                                const toggleExpand = () => {
                                    const newSet = new Set(expandedPrograms);
                                    if (isExpanded) {
                                        newSet.delete(sp.name);
                                    } else {
                                        newSet.add(sp.name);
                                    }
                                    setExpandedPrograms(newSet);
                                };

                                return (
                                    <div key={index}>
                                        {/* Study Program Header */}
                                        <button
                                            onClick={toggleExpand}
                                            className={`w-full px-4 py-4 flex items-center justify-between hover:bg-gray-50 transition-colors ${sp.name.includes('Non Homebase') ? 'bg-orange-50/50' : ''}`}
                                        >
                                            <div className="flex items-center gap-3">
                                                <div className={`p-2 rounded-lg ${sp.name.includes('Non Homebase') ? 'bg-orange-100' : 'bg-blue-100'}`}>
                                                    <Building className={`w-5 h-5 ${sp.name.includes('Non Homebase') ? 'text-orange-600' : 'text-blue-600'}`} />
                                                </div>
                                                <div className="text-left">
                                                    <div className="font-semibold text-gray-900">{sp.name}</div>
                                                    <div className="text-sm text-gray-500">
                                                        {sp.lecturers.length}/{sp.totalLecturers} dosen hadir · {sp.avgPerDay} presensi/hari
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-4">
                                                <div className="text-right">
                                                    <div className={`text-lg font-bold ${sp.name.includes('Non Homebase') ? 'text-orange-600' : 'text-blue-600'}`}>{sp.intensityPct}%</div>
                                                    <div className="text-xs text-gray-500">{sp.count} kehadiran</div>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <div className="w-24 bg-gray-200 rounded-full h-2">
                                                        <div
                                                            className={`h-2 rounded-full ${sp.name.includes('Non Homebase') ? 'bg-orange-500' : 'bg-blue-600'}`}
                                                            style={{ width: `${Math.min(100, sp.intensityPct)}%` }}
                                                        />
                                                    </div>
                                                    <span className="text-sm text-gray-600 w-12">{((sp.count / stats.total) * 100).toFixed(1)}%</span>
                                                </div>
                                                {isExpanded ? (
                                                    <ChevronUp className="w-5 h-5 text-gray-400" />
                                                ) : (
                                                    <ChevronDown className="w-5 h-5 text-gray-400" />
                                                )}
                                            </div>
                                        </button>

                                        {/* Lecturer Details (Collapsible) */}
                                        {isExpanded && (
                                            <div className="bg-gray-50 border-t border-gray-200">
                                                <table className="min-w-full">
                                                    <thead className="bg-gray-100">
                                                        <tr>
                                                            <th className="px-6 py-2 text-left text-xs font-medium text-gray-500 uppercase">No</th>
                                                            <th className="px-6 py-2 text-left text-xs font-medium text-gray-500 uppercase">Nama Dosen</th>
                                                            <th className="px-6 py-2 text-left text-xs font-medium text-gray-500 uppercase">Jumlah Kehadiran</th>
                                                            <th className="px-6 py-2 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-gray-200">
                                                        {sp.lecturers.map((lecturer, lecIndex) => (
                                                            <tr key={lecIndex} className="hover:bg-gray-100">
                                                                <td className="px-6 py-3 text-sm text-gray-600">{lecIndex + 1}</td>
                                                                <td className="px-6 py-3">
                                                                    <div className="flex items-center gap-2">
                                                                        <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center">
                                                                            <User className="w-4 h-4 text-blue-600" />
                                                                        </div>
                                                                        <span className="font-medium text-gray-900">{lecturer.name}</span>
                                                                    </div>
                                                                </td>
                                                                <td className="px-6 py-3">
                                                                    <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-semibold bg-blue-100 text-blue-800">
                                                                        {lecturer.count} kali
                                                                    </span>
                                                                </td>
                                                                <td className="px-6 py-3">
                                                                    {lecturer.count >= 10 ? (
                                                                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700">
                                                                            <CheckCircle className="w-3 h-3" /> Aktif
                                                                        </span>
                                                                    ) : lecturer.count >= 5 ? (
                                                                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-700">
                                                                            <AlertCircle className="w-3 h-3" /> Cukup
                                                                        </span>
                                                                    ) : (
                                                                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-600">
                                                                            <Clock className="w-3 h-3" /> Perlu Pertimbangan
                                                                        </span>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            {/* Verification Modal (Fase 3: Two-Sided Comparison & Automatic Indicator) */}
            {
                selectedRecord && !showImageModal && (() => {
                    const indicator = computeVerificationIndicator(selectedRecord, selectedRecordDetails, matchingBookings);
                    const pairedBookingsMap = pairDetailsWithBookings(selectedRecordDetails, matchingBookings, selectedRecord);

                    return (
                        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 md:p-6 animate-in fade-in duration-200">
                            <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-gray-100">
                                
                                {/* Header */}
                                <div className="p-4 md:p-5 border-b border-gray-200 bg-white flex items-center justify-between shrink-0">
                                    <div className="flex items-center gap-3">
                                        <div className="p-2 bg-blue-50 text-blue-600 rounded-xl">
                                            <ClipboardCheck className="w-5 h-5" />
                                        </div>
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <h3 className="text-base md:text-lg font-bold text-gray-900">
                                                    {selectedRecord.verification_status === 'pending'
                                                        ? getText('Verify Attendance', 'Verifikasi Kehadiran Dosen')
                                                        : getText('Attendance Detail', 'Detail Presensi Dosen')}
                                                </h3>
                                                <span className={`px-2 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wider ${
                                                    selectedRecord.verification_status === 'verified'
                                                        ? 'bg-emerald-100 text-emerald-700'
                                                        : selectedRecord.verification_status === 'rejected'
                                                            ? 'bg-red-100 text-red-700'
                                                            : 'bg-amber-100 text-amber-700'
                                                }`}>
                                                    {selectedRecord.verification_status}
                                                </span>
                                            </div>
                                            <p className="text-xs text-gray-500 mt-0.5">
                                                ID: <span className="font-mono">{selectedRecord.id.substring(0, 8)}...</span> • Tanggal: {format(new Date(selectedRecord.attendance_date), 'dd MMMM yyyy', { locale: localeId })}
                                            </p>
                                        </div>
                                    </div>
                                    <button 
                                        onClick={() => { setSelectedRecord(null); setVerificationNotes(''); setLoadingPhoto(false); setMatchingBookings([]); setLoadingBookings(false); }} 
                                        className="p-2 hover:bg-gray-100 rounded-xl text-gray-400 hover:text-gray-700 transition-colors"
                                        title="Tutup Modal"
                                    >
                                        <X className="w-5 h-5" />
                                    </button>
                                </div>

                                {/* Body - Scrollable */}
                                <div className="p-4 md:p-6 overflow-y-auto space-y-4 flex-1 bg-slate-50/50">

                                    {/* Banner Indikator Otomatis (Fase 3: Hijau hanya jika status borrowed/completed) */}
                                    <div className={`p-4 rounded-xl border ${indicator.cardBg} ${indicator.cardBorder} flex items-start gap-3 shadow-xs`}>
                                        <div className={`p-2 rounded-lg bg-white shadow-xs shrink-0 ${indicator.iconColor}`}>
                                            {indicator.type === 'green' ? <CheckCircle className="w-5 h-5" /> :
                                             indicator.type === 'yellow' ? <AlertTriangle className="w-5 h-5" /> :
                                             indicator.type === 'blue' ? <BookOpen className="w-5 h-5" /> :
                                             <AlertCircle className="w-5 h-5" />}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap mb-1">
                                                <h4 className="font-bold text-sm text-gray-900">{indicator.title}</h4>
                                                <span className={`px-2 py-0.5 rounded-full text-xs font-semibold border ${indicator.badgeBg} ${indicator.badgeText} ${indicator.badgeBorder}`}>
                                                    {indicator.badgeLabel}
                                                </span>
                                            </div>
                                            <p className="text-xs text-gray-600 leading-relaxed">
                                                {indicator.description}
                                            </p>
                                        </div>
                                    </div>

                                    {/* KARTU RINGKAS PRESENSI DOSEN & JADWAL */}
                                    <div className="bg-white rounded-xl p-4 md:p-5 border border-slate-200 shadow-xs space-y-4">
                                        
                                        {/* Header Ringkas: Foto Selfie + Identitas Dosen */}
                                        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
                                            {/* Foto Selfie Presensi */}
                                            <div className="relative w-28 h-28 sm:w-32 sm:h-32 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shadow-xs shrink-0 group">
                                                {loadingPhoto ? (
                                                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 animate-pulse">
                                                        <div className="w-8 h-8 bg-gray-300 rounded-full" />
                                                        <p className="text-[10px] text-gray-400">Memuat foto...</p>
                                                    </div>
                                                ) : selectedRecord.photo_capture ? (
                                                    <>
                                                        <img
                                                            src={selectedRecord.photo_capture}
                                                            alt="Foto presensi"
                                                            className="w-full h-full object-cover cursor-zoom-in group-hover:scale-105 transition-transform duration-300"
                                                            onClick={() => setShowImageModal(true)}
                                                            title="Klik untuk melihat foto ukuran penuh"
                                                        />
                                                        <div className="absolute bottom-1 right-1 px-1.5 py-0.5 bg-black/60 text-white text-[9px] rounded backdrop-blur-xs flex items-center gap-0.5 opacity-90 group-hover:opacity-100">
                                                            <Eye className="w-2.5 h-2.5" /> Perbesar
                                                        </div>
                                                    </>
                                                ) : (
                                                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-gray-400">
                                                        <User className="w-7 h-7 opacity-40" />
                                                        <span className="text-[10px]">Tanpa foto</span>
                                                    </div>
                                                )}
                                            </div>

                                            {/* Profil Dosen, Jam, & Ruangan Scan */}
                                            <div className="flex-1 min-w-0 space-y-2">
                                                <div>
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <h4 className="text-base font-bold text-gray-900">{selectedRecord.lecturer_name}</h4>
                                                        {selectedRecord.lecturer?.is_homebase === false && (
                                                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                                                DLB
                                                            </span>
                                                        )}
                                                    </div>
                                                    <p className="text-xs text-gray-600 font-medium">
                                                        {selectedRecord.study_program?.name || 'Program Studi -'}
                                                    </p>
                                                </div>

                                                <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                                                    <div>
                                                        <span className="text-gray-500 text-[11px] block">Jam Scan Presensi</span>
                                                        <span className="font-semibold text-blue-700 flex items-center gap-1 mt-0.5">
                                                            <Clock className="w-3.5 h-3.5" />
                                                            {selectedRecord.attendance_time?.substring(0, 5)} WIB
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-gray-500 text-[11px] block">Ruangan Discan</span>
                                                        <span className="font-semibold text-gray-900 flex items-center gap-1 mt-0.5">
                                                            <Building className="w-3.5 h-3.5 text-blue-600" />
                                                            {selectedRecord.scanned_room?.name || (selectedRecord.scanned_room_id ? `${selectedRecord.scanned_room_id.substring(0, 8)}...` : 'Tanpa data scan')}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>

                                        {/* DAFTAR JADWAL YANG DIKLAIM & STATUS KESESUAIAN PEMINJAMAN */}
                                        <div className="border-t border-slate-100 pt-3 space-y-2.5">
                                            <div className="flex items-center justify-between">
                                                <span className="font-bold text-xs text-gray-800 flex items-center gap-1.5">
                                                    <BookOpen className="w-4 h-4 text-blue-600" />
                                                    Jadwal yang Diklaim ({selectedRecordDetails.length})
                                                </span>
                                                {loadingBookings && (
                                                    <span className="text-[11px] text-gray-400 flex items-center gap-1">
                                                        <Loader2 className="w-3 h-3 animate-spin text-blue-600" />
                                                        Mengecek peminjaman...
                                                    </span>
                                                )}
                                            </div>

                                            {loadingDetails ? (
                                                <div className="flex items-center justify-center py-4 text-xs text-gray-500 gap-1.5">
                                                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                                                    Memuat jadwal klaim...
                                                </div>
                                            ) : selectedRecordDetails.length > 0 ? (
                                                <div className="space-y-2">
                                                    {selectedRecordDetails.map((detail, idx) => {
                                                        // Ambil hasil pencocokan 1-ke-1 dari pairedBookingsMap
                                                        const detailKey = detail.id || `${detail.course_name}_${detail.start_time}`;
                                                        const pair = pairedBookingsMap.get(detailKey);
                                                        const matchedBooking = pair?.booking;

                                                        const borrower = matchedBooking?.user_info?.full_name || matchedBooking?.user?.full_name;
                                                        const borrowerNim = matchedBooking?.user_info?.identity_number || matchedBooking?.user?.identity_number;
                                                        const isMatched = !!matchedBooking;

                                                        return (
                                                            <div 
                                                                key={detail.id || idx} 
                                                                className={`p-3 rounded-xl border text-xs transition-all ${
                                                                    isMatched
                                                                        ? 'bg-emerald-50 border-emerald-300 ring-1 ring-emerald-200'
                                                                        : 'bg-slate-50 border-slate-200'
                                                                }`}
                                                            >
                                                                <div className="flex items-start justify-between gap-2">
                                                                    <div className="space-y-1 flex-1">
                                                                        <div className="flex items-center gap-2 flex-wrap">
                                                                            <span className="font-bold text-gray-900 text-sm">
                                                                                {detail.course_name || detail.session_type || 'Kegiatan Perkuliahan'}
                                                                            </span>
                                                                            {detail.class_group && (
                                                                                <span className="px-1.5 py-0.5 rounded bg-white text-gray-700 font-semibold border border-slate-200 text-[11px]">
                                                                                    Rombel {detail.class_group}
                                                                                </span>
                                                                            )}
                                                                            {detail.semester && (
                                                                                <span className="px-1.5 py-0.5 rounded bg-white text-gray-600 border border-slate-200 text-[11px]">
                                                                                    {detail.semester}
                                                                                </span>
                                                                            )}
                                                                        </div>

                                                                        <div className="flex items-center gap-3 text-gray-600 text-[11px] flex-wrap">
                                                                            {detail.start_time && detail.end_time && (
                                                                                <div className="flex items-center gap-1.5">
                                                                                    <Clock className="w-3 h-3 text-gray-400" />
                                                                                    <span>Jadwal: {detail.start_time.substring(0, 5)} - {detail.end_time.substring(0, 5)} WIB</span>
                                                                                </div>
                                                                            )}
                                                                            {detail.room_name && (
                                                                                <div className="flex items-center gap-1 text-gray-600">
                                                                                    <Building className="w-3 h-3 text-gray-400" />
                                                                                    <span>Ruang Jadwal: <strong className="text-gray-700">{detail.room_name}</strong></span>
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    </div>

                                                                    {/* BADGE STATUS: HIJAU & CENTANG JIKA SESUAI PEMINJAMAN */}
                                                                    <div>
                                                                        {isMatched ? (
                                                                            <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1 shadow-xs">
                                                                                <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                                                                Sesuai Peminjaman
                                                                            </span>
                                                                        ) : (
                                                                            <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-200/70 text-slate-600 border border-slate-200">
                                                                                Jadwal Reguler
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                </div>

                                                                {/* INFO DETAIL PEMINJAM MAHASISWA & RUANGAN YANG DIPINJAM */}
                                                                {isMatched && matchedBooking && (
                                                                    <div className="mt-2 pt-2 border-t border-emerald-200/60 flex items-center justify-between flex-wrap gap-2 text-[11px] text-emerald-900 bg-white/80 px-2.5 py-1.5 rounded-lg">
                                                                        <div className="flex items-center gap-2 flex-wrap">
                                                                            <div className="flex items-center gap-1.5 font-medium">
                                                                                <User className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                                                                <span>Peminjam: <strong>{borrower || 'Mahasiswa'}</strong> {borrowerNim ? `(${borrowerNim})` : ''}</span>
                                                                            </div>
                                                                            {(matchedBooking.room?.name || matchedBooking.room?.code) && (
                                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 font-bold border border-emerald-300 text-[11px]">
                                                                                    <Building className="w-3 h-3 text-emerald-600" />
                                                                                    Ruang Dipinjam: {matchedBooking.room?.name || matchedBooking.room?.code}
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                        <span className="text-emerald-700 font-mono text-[10px] font-medium">
                                                                            Booking: {formatWIBTime(matchedBooking.start_time)} - {formatWIBTime(matchedBooking.end_time)} WIB
                                                                        </span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            ) : (
                                                <div className="p-3 bg-slate-50 rounded-lg text-xs text-gray-500 italic">
                                                    Tidak ada rincian jadwal kegiatan spesifik yang dicatat.
                                                </div>
                                            )}

                                            {/* Catatan / Alasan Dosen Jika Ada */}
                                            {selectedRecord.additional_notes && (
                                                <div className="p-2.5 bg-amber-50/80 rounded-lg border border-amber-200 text-xs">
                                                    <span className="font-bold text-amber-900 block mb-0.5">
                                                        📝 Catatan / Alasan Dosen:
                                                    </span>
                                                    <p className="text-amber-950 whitespace-pre-wrap leading-relaxed">
                                                        {selectedRecord.additional_notes}
                                                    </p>
                                                </div>
                                            )}
                                        </div>

                                    </div>

                                    {/* 3. CATATAN VERIFIKATOR */}
                                    <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs">
                                        <label className="block text-xs font-bold text-gray-800 uppercase tracking-wider mb-1.5">
                                            {getText('Verification Notes', 'Catatan Verifikator (Opsional)')}
                                        </label>
                                        <textarea
                                            value={verificationNotes}
                                            onChange={(e) => setVerificationNotes(e.target.value)}
                                            placeholder={getText('Tambahkan catatan verifikasi, misal: Kelas pengganti disetujui, bukti foto jelas...', 'Tambahkan catatan verifikasi, misal: Kelas pengganti disetujui, bukti foto jelas...')}
                                            rows={2}
                                            className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                                        />
                                    </div>

                                </div>

                                {/* Footer Sticky Buttons */}
                                <div className="p-4 md:p-5 border-t border-gray-200 bg-white flex gap-3 shrink-0">
                                    <button
                                        onClick={() => handleVerify('rejected')}
                                        disabled={processing}
                                        className="flex-1 py-2.5 px-4 bg-red-600 text-white text-sm font-semibold rounded-xl hover:bg-red-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                                    >
                                        <XCircle className="w-4 h-4" />
                                        {getText('Reject', 'Tolak Presensi')}
                                    </button>
                                    <button
                                        onClick={() => handleVerify('verified')}
                                        disabled={processing}
                                        className="flex-1 py-2.5 px-4 bg-emerald-600 text-white text-sm font-semibold rounded-xl hover:bg-emerald-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                                    >
                                        {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                                        {getText('Verify', 'Verifikasi & Setujui')}
                                    </button>
                                </div>

                            </div>
                        </div>
                    );
                })()
            }

            {/* Image Modal */}
            {
                showImageModal && selectedRecord?.photo_capture && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-90" onClick={() => setShowImageModal(false)}>
                        <button className="absolute top-4 right-4 p-2 text-white hover:bg-white/20 rounded-full" onClick={() => setShowImageModal(false)}>
                            <X className="w-8 h-8" />
                        </button>
                        <img src={selectedRecord.photo_capture} alt="" className="max-w-full max-h-full object-contain" />
                    </div>
                )
            }

            {/* Settings Modal */}
            {showSettingsModal && (
                <div className="fixed inset-0 z-50 overflow-y-auto">
                    <div className="flex items-center justify-center min-h-screen pt-4 px-4 pb-20">
                        <div className="fixed inset-0 bg-black bg-opacity-50 transition-opacity" onClick={() => setShowSettingsModal(false)} />
                        <div className="relative bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden">
                            {/* Modal Header */}
                            <div className="bg-gradient-to-r from-teal-500 to-emerald-500 px-6 py-4">
                                <div className="flex items-center justify-between">
                                    <h2 className="text-xl font-bold text-white flex items-center gap-2">
                                        <Settings className="w-6 h-6" />
                                        {getText('Attendance Settings', 'Pengaturan Presensi')}
                                    </h2>
                                    <button onClick={() => setShowSettingsModal(false)} className="p-2 text-white hover:bg-white/20 rounded-full">
                                        <X className="w-5 h-5" />
                                    </button>
                                </div>
                                {/* Month/Year Selector */}
                                <div className="flex items-center gap-3 mt-3">
                                    <select
                                        value={settingsMonth}
                                        onChange={(e) => setSettingsMonth(parseInt(e.target.value))}
                                        className="px-3 py-1.5 rounded-lg bg-white/20 text-white border border-white/30 focus:outline-none"
                                    >
                                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(m => (
                                            <option key={m} value={m} className="text-gray-900">
                                                {format(new Date(2024, m - 1, 1), 'MMMM', { locale: localeId })}
                                            </option>
                                        ))}
                                    </select>
                                    <select
                                        value={settingsYear}
                                        onChange={(e) => setSettingsYear(parseInt(e.target.value))}
                                        className="px-3 py-1.5 rounded-lg bg-white/20 text-white border border-white/30 focus:outline-none"
                                    >
                                        {[2024, 2025, 2026, 2027].map(y => (
                                            <option key={y} value={y} className="text-gray-900">{y}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {/* Tabs */}
                            <div className="border-b border-gray-200">
                                <div className="flex">
                                    <button
                                        onClick={() => setSettingsTab('weeks')}
                                        className={`flex-1 py-3 px-4 font-medium text-sm border-b-2 transition-colors flex items-center justify-center gap-2 ${settingsTab === 'weeks' ? 'border-teal-500 text-teal-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
                                    >
                                        <Calendar className="w-4 h-4" />
                                        {getText('Week Settings', 'Pengaturan Minggu')}
                                    </button>
                                    <button
                                        onClick={() => setSettingsTab('holidays')}
                                        className={`flex-1 py-3 px-4 font-medium text-sm border-b-2 transition-colors flex items-center justify-center gap-2 ${settingsTab === 'holidays' ? 'border-teal-500 text-teal-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
                                    >
                                        <CalendarOff className="w-4 h-4" />
                                        {getText('Special Dates', 'Tanggal Libur')}
                                    </button>
                                    <button
                                        onClick={() => setSettingsTab('rates')}
                                        className={`flex-1 py-3 px-4 font-medium text-sm border-b-2 transition-colors flex items-center justify-center gap-2 ${settingsTab === 'rates' ? 'border-teal-500 text-teal-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
                                    >
                                        <DollarSign className="w-4 h-4" />
                                        {getText('Payment Rates', 'Tarif Pembayaran')}
                                    </button>
                                    <button
                                        onClick={() => setSettingsTab('limits')}
                                        className={`flex-1 py-3 px-4 font-medium text-sm border-b-2 transition-colors flex items-center justify-center gap-2 ${settingsTab === 'limits' ? 'border-teal-500 text-teal-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
                                    >
                                        <SlidersHorizontal className="w-4 h-4" />
                                        {getText('Attendance Limits', 'Batas Presensi')}
                                    </button>
                                </div>
                            </div>

                            {/* Modal Content */}
                            <div className="p-6 overflow-y-auto max-h-[60vh]">
                                {/* Week Settings Tab */}
                                {settingsTab === 'weeks' && (
                                    <div className="space-y-4">
                                        {/* Disable Attendance Section */}
                                        <div className={`p-4 rounded-xl border-2 ${globalSettings.is_attendance_disabled ? 'bg-red-50 border-red-300' : 'bg-green-50 border-green-300'}`}>
                                            <div className="flex items-center justify-between mb-4">
                                                <div className="flex items-center gap-3">
                                                    <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${globalSettings.is_attendance_disabled ? 'bg-red-200' : 'bg-green-200'}`}>
                                                        <CalendarOff className={`w-5 h-5 ${globalSettings.is_attendance_disabled ? 'text-red-600' : 'text-green-600'}`} />
                                                    </div>
                                                    <div>
                                                        <h4 className="font-semibold text-gray-900">Status Presensi</h4>
                                                        <p className={`text-sm ${globalSettings.is_attendance_disabled ? 'text-red-600' : 'text-green-600'}`}>
                                                            {globalSettings.is_attendance_disabled ? 'Presensi DITUTUP' : 'Presensi AKTIF'}
                                                        </p>
                                                    </div>
                                                </div>
                                                <label className="relative inline-flex items-center cursor-pointer">
                                                    <input
                                                        type="checkbox"
                                                        checked={globalSettings.is_attendance_disabled}
                                                        onChange={(e) => setGlobalSettings({ ...globalSettings, is_attendance_disabled: e.target.checked })}
                                                        className="sr-only peer"
                                                    />
                                                    <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-red-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[4px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-6 after:w-6 after:transition-all peer-checked:bg-red-500"></div>
                                                    <span className="ml-3 text-sm font-medium text-gray-700">Tutup</span>
                                                </label>
                                            </div>

                                            {globalSettings.is_attendance_disabled && (
                                                <div className="space-y-3 pt-3 border-t border-red-200">
                                                    <div>
                                                        <label className="block text-xs text-gray-600 mb-1">Mulai Tanggal (Opsional)</label>
                                                        <input
                                                            type="date"
                                                            value={globalSettings.disabled_from_date || ''}
                                                            onChange={(e) => setGlobalSettings({ ...globalSettings, disabled_from_date: e.target.value || null })}
                                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-xs text-gray-600 mb-1">Pesan untuk Dosen</label>
                                                        <textarea
                                                            value={globalSettings.disabled_message}
                                                            onChange={(e) => setGlobalSettings({ ...globalSettings, disabled_message: e.target.value })}
                                                            placeholder="Mohon maaf presensi transport ditutup karena..."
                                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg resize-none"
                                                            rows={2}
                                                        />
                                                    </div>
                                                </div>
                                            )}

                                            <button
                                                onClick={handleSaveGlobalSettings}
                                                disabled={savingSettings}
                                                className={`mt-4 w-full py-2 font-medium rounded-lg flex items-center justify-center gap-2 ${globalSettings.is_attendance_disabled ? 'bg-red-600 hover:bg-red-700 text-white' : 'bg-green-600 hover:bg-green-700 text-white'} disabled:opacity-50`}
                                            >
                                                <Save className="w-4 h-4" />
                                                Simpan Pengaturan
                                            </button>
                                        </div>

                                        <hr className="border-gray-200" />

                                        <p className="text-sm text-gray-500">
                                            {getText('Configure active weeks for the selected month. Saturdays and Sundays are always off.', 'Atur minggu aktif untuk bulan yang dipilih. Sabtu dan Minggu selalu libur.')}
                                        </p>

                                        {/* Add New Week */}
                                        <div className="bg-gray-50 p-4 rounded-xl border border-gray-200">
                                            <h4 className="font-medium text-gray-900 mb-3 flex items-center gap-2">
                                                <Plus className="w-4 h-4" />
                                                {getText('Add Week', 'Tambah Minggu')}
                                            </h4>
                                            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                                <div>
                                                    <label className="block text-xs text-gray-600 mb-1">{getText('Week Number', 'Minggu Ke')}</label>
                                                    <select
                                                        value={newWeekSetting.week_number}
                                                        onChange={(e) => setNewWeekSetting({ ...newWeekSetting, week_number: parseInt(e.target.value) })}
                                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                                                    >
                                                        {[1, 2, 3, 4, 5].map(w => (
                                                            <option key={w} value={w}>Minggu {w}</option>
                                                        ))}
                                                    </select>
                                                </div>
                                                <div>
                                                    <label className="block text-xs text-gray-600 mb-1">{getText('Start Date', 'Tanggal Mulai')}</label>
                                                    <input
                                                        type="date"
                                                        value={newWeekSetting.start_date}
                                                        onChange={(e) => setNewWeekSetting({ ...newWeekSetting, start_date: e.target.value })}
                                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs text-gray-600 mb-1">{getText('End Date', 'Tanggal Akhir')}</label>
                                                    <input
                                                        type="date"
                                                        value={newWeekSetting.end_date}
                                                        onChange={(e) => setNewWeekSetting({ ...newWeekSetting, end_date: e.target.value })}
                                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                                                    />
                                                </div>
                                                <div className="flex items-end">
                                                    <button
                                                        onClick={handleSaveWeekSetting}
                                                        disabled={savingSettings}
                                                        className="w-full px-4 py-2 bg-teal-600 text-white rounded-lg hover:bg-teal-700 disabled:opacity-50 flex items-center justify-center gap-2"
                                                    >
                                                        <Save className="w-4 h-4" />
                                                        {getText('Save', 'Simpan')}
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Existing Week Settings */}
                                        <div className="space-y-2">
                                            {weekSettings.length === 0 ? (
                                                <p className="text-center text-gray-500 py-4">{getText('No week settings for this month', 'Belum ada pengaturan minggu untuk bulan ini')}</p>
                                            ) : (
                                                weekSettings.map((week) => (
                                                    <div key={week.id} className="flex items-center justify-between p-3 bg-white border border-gray-200 rounded-lg">
                                                        <div className="flex items-center gap-3">
                                                            <div className="w-10 h-10 bg-teal-100 rounded-lg flex items-center justify-center">
                                                                <span className="font-bold text-teal-600">{week.week_number}</span>
                                                            </div>
                                                            <div>
                                                                <p className="font-medium text-gray-900">Minggu {week.week_number}</p>
                                                                <p className="text-sm text-gray-500">
                                                                    {format(new Date(week.start_date), 'd MMM', { locale: localeId })} - {format(new Date(week.end_date), 'd MMM yyyy', { locale: localeId })}
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${week.is_active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                                                            {week.is_active ? 'Aktif' : 'Non-Aktif'}
                                                        </span>
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                    </div>
                                )}

                                {/* Special Dates Tab */}
                                {settingsTab === 'holidays' && (
                                    <div className="space-y-4">
                                        <p className="text-sm text-gray-500 mb-4">
                                            {getText('Mark special dates when lecturers cannot submit attendance. Add a reason that will be shown to lecturers.', 'Tandai tanggal khusus dimana dosen tidak bisa melakukan presensi. Tambahkan alasan yang akan ditampilkan ke dosen.')}
                                        </p>

                                        {/* Add New Special Date */}
                                        <div className="bg-red-50 p-4 rounded-xl border border-red-200">
                                            <h4 className="font-medium text-red-900 mb-3 flex items-center gap-2">
                                                <Plus className="w-4 h-4" />
                                                {getText('Add Special Date', 'Tambah Tanggal Khusus')}
                                            </h4>
                                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                                <div>
                                                    <label className="block text-xs text-gray-600 mb-1">{getText('Date', 'Tanggal')}</label>
                                                    <input
                                                        type="date"
                                                        value={newSpecialDate.date}
                                                        onChange={(e) => setNewSpecialDate({ ...newSpecialDate, date: e.target.value })}
                                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs text-gray-600 mb-1">{getText('Reason', 'Alasan')}</label>
                                                    <input
                                                        type="text"
                                                        value={newSpecialDate.reason}
                                                        onChange={(e) => setNewSpecialDate({ ...newSpecialDate, reason: e.target.value })}
                                                        placeholder={getText('e.g. National Holiday', 'cth: Hari Libur Nasional')}
                                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                                                    />
                                                </div>
                                                <div className="flex items-end">
                                                    <button
                                                        onClick={handleSaveSpecialDate}
                                                        disabled={savingSettings}
                                                        className="w-full px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 flex items-center justify-center gap-2"
                                                    >
                                                        <Save className="w-4 h-4" />
                                                        {getText('Save', 'Simpan')}
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Existing Special Dates */}
                                        <div className="space-y-2">
                                            {specialDates.length === 0 ? (
                                                <p className="text-center text-gray-500 py-4">{getText('No special dates for this month', 'Belum ada tanggal khusus untuk bulan ini')}</p>
                                            ) : (
                                                specialDates.map((sd) => (
                                                    <div key={sd.id} className="flex items-center justify-between p-3 bg-white border border-red-200 rounded-lg">
                                                        <div className="flex items-center gap-3">
                                                            <div className="w-10 h-10 bg-red-100 rounded-lg flex items-center justify-center">
                                                                <CalendarOff className="w-5 h-5 text-red-600" />
                                                            </div>
                                                            <div>
                                                                <p className="font-medium text-gray-900">
                                                                    {format(new Date(sd.date), 'EEEE, d MMMM yyyy', { locale: localeId })}
                                                                </p>
                                                                <p className="text-sm text-red-600">{sd.reason}</p>
                                                            </div>
                                                        </div>
                                                        <button
                                                            onClick={() => handleDeleteSpecialDate(sd.id!)}
                                                            className="p-2 text-red-600 hover:bg-red-50 rounded-lg"
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                    </div>
                                )}

                                {/* Payment Rates Tab */}
                                {settingsTab === 'rates' && (
                                    <div className="space-y-4">
                                        <p className="text-sm text-gray-500 mb-4">
                                            {getText('Set payment rates for HBV (Homebase Vokasi) and NHBV (Non Homebase Vokasi) lecturers.', 'Atur tarif pembayaran untuk dosen HBV (Homebase Vokasi) dan NHBV (Non Homebase Vokasi).')}
                                        </p>

                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            {/* HBV Rate */}
                                            <div className="bg-blue-50 p-4 rounded-xl border border-blue-200">
                                                <h4 className="font-medium text-blue-900 mb-3">HBV (Homebase Vokasi)</h4>
                                                <div className="flex items-center gap-2">
                                                    <span className="text-gray-600">Rp</span>
                                                    <input
                                                        id="hbv-rate-input"
                                                        type="number"
                                                        defaultValue={paymentRates.find(r => r.lecturer_type === 'HBV')?.rate || 75000}
                                                        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg"
                                                    />
                                                </div>
                                                <p className="text-xs text-gray-500 mt-2">Per kehadiran terverifikasi</p>
                                                <button
                                                    onClick={() => {
                                                        const input = document.getElementById('hbv-rate-input') as HTMLInputElement;
                                                        handleSavePaymentRate('HBV', parseFloat(input.value));
                                                    }}
                                                    disabled={savingSettings}
                                                    className="mt-3 w-full px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center justify-center gap-2"
                                                >
                                                    <Save className="w-4 h-4" />
                                                    Simpan HBV
                                                </button>
                                            </div>

                                            {/* NHBV Rate */}
                                            <div className="bg-orange-50 p-4 rounded-xl border border-orange-200">
                                                <h4 className="font-medium text-orange-900 mb-3">NHBV (Non Homebase Vokasi)</h4>
                                                <div className="flex items-center gap-2">
                                                    <span className="text-gray-600">Rp</span>
                                                    <input
                                                        id="nhbv-rate-input"
                                                        type="number"
                                                        defaultValue={paymentRates.find(r => r.lecturer_type === 'NHBV')?.rate || 75000}
                                                        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg"
                                                    />
                                                </div>
                                                <p className="text-xs text-gray-500 mt-2">Per kehadiran terverifikasi</p>
                                                <button
                                                    onClick={() => {
                                                        const input = document.getElementById('nhbv-rate-input') as HTMLInputElement;
                                                        handleSavePaymentRate('NHBV', parseFloat(input.value));
                                                    }}
                                                    disabled={savingSettings}
                                                    className="mt-3 w-full px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50 flex items-center justify-center gap-2"
                                                >
                                                    <Save className="w-4 h-4" />
                                                    Simpan NHBV
                                                </button>
                                            </div>
                                        </div>

                                    </div>
                                )}

                                {/* Attendance Limits Tab */}
                                {settingsTab === 'limits' && (
                                    <div className="space-y-6">
                                        <div className="bg-gradient-to-r from-indigo-50 to-purple-50 p-4 rounded-xl border border-indigo-200">
                                            <h3 className="text-base font-semibold text-gray-900 mb-1 flex items-center gap-2">
                                                <SlidersHorizontal className="w-5 h-5 text-indigo-600" />
                                                {getText('Maximum Weekly Attendance Limits', 'Batas Maksimal Presensi Per Minggu')}
                                            </h3>
                                            <p className="text-sm text-gray-500">
                                                {getText(
                                                    'Set the maximum number of attendance submissions per week for each lecturer type. This limit is applied separately for homebase and non-homebase lecturers.',
                                                    'Atur jumlah maksimal presensi per minggu untuk masing-masing tipe dosen. Batas ini berlaku terpisah untuk dosen homebase dan non-homebase.'
                                                )}
                                            </p>
                                        </div>

                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            {/* HBV Max Weekly */}
                                            <div className="bg-blue-50 p-5 rounded-xl border border-blue-200">
                                                <div className="flex items-center gap-3 mb-4">
                                                    <div className="w-10 h-10 bg-blue-200 rounded-lg flex items-center justify-center">
                                                        <Users className="w-5 h-5 text-blue-700" />
                                                    </div>
                                                    <div>
                                                        <h4 className="font-semibold text-blue-900">HBV (Homebase Vokasi)</h4>
                                                        <p className="text-xs text-blue-600">Dosen tetap / homebase</p>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-3">
                                                    <span className="text-gray-600 text-sm font-medium">Maksimal:</span>
                                                    <select
                                                        value={globalSettings.max_weekly_attendance_hbv}
                                                        onChange={(e) => setGlobalSettings(prev => ({
                                                            ...prev,
                                                            max_weekly_attendance_hbv: parseInt(e.target.value)
                                                        }))}
                                                        className="flex-1 px-3 py-2.5 border border-blue-300 rounded-lg bg-white text-blue-900 font-medium focus:ring-2 focus:ring-blue-400 focus:border-blue-400"
                                                    >
                                                        {[1, 2, 3, 4, 5, 6, 7].map(n => (
                                                            <option key={n} value={n}>{n}x per minggu</option>
                                                        ))}
                                                    </select>
                                                </div>
                                                <div className="mt-3 p-2 bg-blue-100 rounded-lg">
                                                    <p className="text-xs text-blue-700 text-center">
                                                        ✅ Dosen homebase dapat presensi maksimal <strong>{globalSettings.max_weekly_attendance_hbv}x</strong> per minggu
                                                    </p>
                                                </div>
                                            </div>

                                            {/* NHBV Max Weekly */}
                                            <div className="bg-orange-50 p-5 rounded-xl border border-orange-200">
                                                <div className="flex items-center gap-3 mb-4">
                                                    <div className="w-10 h-10 bg-orange-200 rounded-lg flex items-center justify-center">
                                                        <Users className="w-5 h-5 text-orange-700" />
                                                    </div>
                                                    <div>
                                                        <h4 className="font-semibold text-orange-900">NHBV (Non Homebase Vokasi)</h4>
                                                        <p className="text-xs text-orange-600">Dosen luar biasa / non-homebase</p>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-3">
                                                    <span className="text-gray-600 text-sm font-medium">Maksimal:</span>
                                                    <select
                                                        value={globalSettings.max_weekly_attendance_nhbv}
                                                        onChange={(e) => setGlobalSettings(prev => ({
                                                            ...prev,
                                                            max_weekly_attendance_nhbv: parseInt(e.target.value)
                                                        }))}
                                                        className="flex-1 px-3 py-2.5 border border-orange-300 rounded-lg bg-white text-orange-900 font-medium focus:ring-2 focus:ring-orange-400 focus:border-orange-400"
                                                    >
                                                        {[1, 2, 3, 4, 5, 6, 7].map(n => (
                                                            <option key={n} value={n}>{n}x per minggu</option>
                                                        ))}
                                                    </select>
                                                </div>
                                                <div className="mt-3 p-2 bg-orange-100 rounded-lg">
                                                    <p className="text-xs text-orange-700 text-center">
                                                        ✅ Dosen non-homebase dapat presensi maksimal <strong>{globalSettings.max_weekly_attendance_nhbv}x</strong> per minggu
                                                    </p>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Summary & Info */}
                                        <div className="bg-amber-50 p-4 rounded-xl border border-amber-200">
                                            <div className="flex items-start gap-3">
                                                <AlertCircle className="w-5 h-5 text-amber-600 mt-0.5 flex-shrink-0" />
                                                <div className="text-sm text-amber-800">
                                                    <p className="font-medium mb-1">Informasi Penting:</p>
                                                    <ul className="list-disc list-inside space-y-1 text-xs">
                                                        <li>Batas ini dihitung berdasarkan minggu aktif yang sudah diatur di tab "Pengaturan Minggu"</li>
                                                        <li>Dosen yang sudah mencapai batas tidak akan bisa melakukan presensi lagi di minggu tersebut</li>
                                                        <li>Perubahan berlaku segera setelah disimpan</li>
                                                    </ul>
                                                </div>
                                            </div>
                                        </div>

                                        <button
                                            onClick={handleSaveGlobalSettings}
                                            disabled={savingSettings}
                                            className="w-full px-4 py-3 bg-gradient-to-r from-indigo-600 to-purple-600 text-white rounded-xl hover:from-indigo-700 hover:to-purple-700 disabled:opacity-50 flex items-center justify-center gap-2 font-medium shadow-lg shadow-indigo-200 transition-all"
                                        >
                                            <Save className="w-4 h-4" />
                                            {savingSettings ? 'Menyimpan...' : 'Simpan Batas Presensi Mingguan'}
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Manual Attendance Modal */}
            {showManualAttendanceModal && (
                <div className="fixed inset-0 z-50 overflow-y-auto">
                    <div className="flex items-center justify-center min-h-screen pt-4 px-4 pb-20">
                        <div className="fixed inset-0 bg-black bg-opacity-50 transition-opacity" onClick={() => setShowManualAttendanceModal(false)} />
                        <div className="relative bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden">
                            {/* Modal Header */}
                            <div className="bg-gradient-to-r from-blue-600 to-indigo-600 px-6 py-4">
                                <div className="flex items-center justify-between">
                                    <h2 className="text-lg font-bold text-white flex items-center gap-2">
                                        <UserPlus className="w-5 h-5" />
                                        {getText('Manual Attendance Input', 'Input Presensi Manual')}
                                    </h2>
                                    <button onClick={() => setShowManualAttendanceModal(false)} className="p-2 text-white hover:bg-white/20 rounded-full">
                                        <X className="w-5 h-5" />
                                    </button>
                                </div>
                                <p className="text-blue-100 text-sm mt-1">Untuk backup - otomatis terverifikasi</p>
                            </div>

                            {/* Modal Content */}
                            <div className="p-6 space-y-4">
                                {/* Lecturer Selection - Searchable Dropdown */}
                                <div ref={lecturerDropdownRef} className="relative">
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        {getText('Lecturer', 'Dosen')} <span className="text-red-500">*</span>
                                    </label>
                                    <div className="relative">
                                        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                                        <input
                                            type="text"
                                            value={lecturerSearchTerm}
                                            onChange={(e) => {
                                                setLecturerSearchTerm(e.target.value);
                                                setShowLecturerDropdown(true);
                                                if (e.target.value === '') {
                                                    setManualAttendance(prev => ({ ...prev, lecturer_user_id: '' }));
                                                }
                                            }}
                                            onFocus={() => setShowLecturerDropdown(true)}
                                            placeholder="Ketik nama dosen untuk mencari..."
                                            className="w-full pl-10 pr-10 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                        />
                                        {manualAttendance.lecturer_user_id && (
                                            <button
                                                onClick={() => {
                                                    setLecturerSearchTerm('');
                                                    setManualAttendance(prev => ({ ...prev, lecturer_user_id: '' }));
                                                    setShowLecturerDropdown(false);
                                                }}
                                                className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
                                            >
                                                <X className="w-4 h-4" />
                                            </button>
                                        )}
                                    </div>
                                    {showLecturerDropdown && (
                                        <div className="absolute z-50 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-lg max-h-52 overflow-y-auto">
                                            {allLecturers
                                                .filter(l => {
                                                    if (!lecturerSearchTerm) return true;
                                                    return l.full_name.toLowerCase().includes(lecturerSearchTerm.toLowerCase());
                                                })
                                                .map(l => (
                                                    <button
                                                        key={l.id}
                                                        onClick={() => {
                                                            setManualAttendance(prev => ({ ...prev, lecturer_user_id: l.id }));
                                                            setLecturerSearchTerm(l.full_name + (l.is_homebase === false ? ' (Non-HB)' : ''));
                                                            setShowLecturerDropdown(false);
                                                        }}
                                                        className={`w-full text-left px-4 py-2.5 text-sm hover:bg-blue-50 transition-colors flex items-center justify-between ${manualAttendance.lecturer_user_id === l.id ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-700'
                                                            }`}
                                                    >
                                                        <span>{l.full_name}</span>
                                                        {l.is_homebase === false && (
                                                            <span className="ml-2 text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded-full">Non-HB</span>
                                                        )}
                                                    </button>
                                                ))}
                                            {allLecturers.filter(l => !lecturerSearchTerm || l.full_name.toLowerCase().includes(lecturerSearchTerm.toLowerCase())).length === 0 && (
                                                <div className="px-4 py-3 text-sm text-gray-500 text-center">
                                                    Tidak ada dosen ditemukan
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {/* Date & Time */}
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">
                                            {getText('Date', 'Tanggal')} <span className="text-red-500">*</span>
                                        </label>
                                        <input
                                            type="date"
                                            value={manualAttendance.attendance_date}
                                            onChange={(e) => setManualAttendance(prev => ({ ...prev, attendance_date: e.target.value }))}
                                            className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">
                                            {getText('Time', 'Waktu')} <span className="text-red-500">*</span>
                                        </label>
                                        <input
                                            type="time"
                                            value={manualAttendance.attendance_time}
                                            onChange={(e) => setManualAttendance(prev => ({ ...prev, attendance_time: e.target.value }))}
                                            className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                        />
                                    </div>
                                </div>

                                {/* Purpose */}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        {getText('Purpose', 'Tujuan')}
                                    </label>
                                    <select
                                        value={manualAttendance.purpose}
                                        onChange={(e) => setManualAttendance(prev => ({ ...prev, purpose: e.target.value as any }))}
                                        className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                    >
                                        <option value="mengajar">Mengajar</option>
                                        <option value="sidang">Sidang</option>
                                        <option value="lainnya">Lainnya</option>
                                    </select>
                                </div>

                                {/* Notes */}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        {getText('Notes', 'Catatan')} <span className="text-gray-400 text-xs">(Opsional)</span>
                                    </label>
                                    <textarea
                                        value={manualAttendance.additional_notes}
                                        onChange={(e) => setManualAttendance(prev => ({ ...prev, additional_notes: e.target.value }))}
                                        placeholder="Catatan tambahan..."
                                        rows={2}
                                        className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
                                    />
                                </div>

                                {/* Info Box */}
                                <div className="bg-blue-50 p-3 rounded-lg border border-blue-200">
                                    <div className="flex items-start gap-2">
                                        <AlertCircle className="w-4 h-4 text-blue-600 mt-0.5 flex-shrink-0" />
                                        <div className="text-xs text-blue-700">
                                            <p>Presensi manual otomatis berstatus <strong>Terverifikasi</strong> dan akan ditandai sebagai input admin.</p>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Modal Footer */}
                            <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex gap-3">
                                <button
                                    onClick={() => setShowManualAttendanceModal(false)}
                                    className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition-colors font-medium"
                                >
                                    {getText('Cancel', 'Batal')}
                                </button>
                                <button
                                    onClick={handleSaveManualAttendance}
                                    disabled={savingManualAttendance || !manualAttendance.lecturer_user_id}
                                    className="flex-1 px-4 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors flex items-center justify-center gap-2 font-medium"
                                >
                                    {savingManualAttendance ? (
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                    ) : (
                                        <Save className="w-4 h-4" />
                                    )}
                                    {savingManualAttendance ? 'Menyimpan...' : getText('Save', 'Simpan')}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit Attendance Modal */}
            {showEditAttendanceModal && editingRecord && (
                <div className="fixed inset-0 z-50 overflow-y-auto">
                    <div className="flex items-center justify-center min-h-screen pt-4 px-4 pb-20">
                        <div className="fixed inset-0 bg-black bg-opacity-50 transition-opacity" onClick={() => { setShowEditAttendanceModal(false); setShowEditLecturerDropdown(false); }} />
                        <div className="relative bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden">
                            {/* Modal Header */}
                            <div className="bg-gradient-to-r from-amber-500 to-orange-500 px-6 py-4">
                                <div className="flex items-center justify-between">
                                    <h2 className="text-lg font-bold text-white flex items-center gap-2">
                                        <Pencil className="w-5 h-5" />
                                        Edit Dosen Presensi
                                    </h2>
                                    <button onClick={() => { setShowEditAttendanceModal(false); setShowEditLecturerDropdown(false); }} className="p-2 text-white hover:bg-white/20 rounded-full">
                                        <X className="w-5 h-5" />
                                    </button>
                                </div>
                                <p className="text-amber-100 text-sm mt-1">Ganti atribusi dosen pada data presensi ini</p>
                            </div>

                            {/* Modal Content */}
                            <div className="p-6 space-y-4">
                                {/* Info record yang sedang diedit */}
                                <div className="bg-gray-50 rounded-xl p-4 border border-gray-200 text-sm space-y-1">
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">Tanggal</span>
                                        <span className="font-medium text-gray-800">{format(new Date(editingRecord.attendance_date), 'dd MMM yyyy', { locale: localeId })} · {editingRecord.attendance_time?.substring(0, 5)}</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">Tujuan</span>
                                        <span className="font-medium text-gray-800 capitalize">{editingRecord.purpose}</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">Dosen Saat Ini</span>
                                        <span className="font-medium text-amber-700">{editingRecord.lecturer_name}</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">ID Record</span>
                                        <span className="font-mono text-xs text-gray-400">#{editingRecord.id.substring(0, 8)}</span>
                                    </div>
                                </div>

                                {/* Lecturer Selection - Searchable Dropdown */}
                                <div ref={editLecturerDropdownRef} className="relative">
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Ganti ke Dosen <span className="text-red-500">*</span>
                                    </label>
                                    <div className="relative">
                                        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                                        <input
                                            type="text"
                                            value={editLecturerSearchTerm}
                                            onChange={(e) => {
                                                setEditLecturerSearchTerm(e.target.value);
                                                setShowEditLecturerDropdown(true);
                                                if (e.target.value === '') {
                                                    setEditSelectedLecturerId('');
                                                }
                                            }}
                                            onFocus={() => setShowEditLecturerDropdown(true)}
                                            placeholder="Ketik nama dosen untuk mencari..."
                                            className="w-full pl-10 pr-10 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
                                        />
                                        {editSelectedLecturerId && (
                                            <button
                                                onClick={() => {
                                                    setEditLecturerSearchTerm('');
                                                    setEditSelectedLecturerId('');
                                                    setShowEditLecturerDropdown(false);
                                                }}
                                                className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
                                            >
                                                <X className="w-4 h-4" />
                                            </button>
                                        )}
                                    </div>
                                    {showEditLecturerDropdown && (
                                        <div className="absolute z-50 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-lg max-h-52 overflow-y-auto">
                                            {allLecturers
                                                .filter(l => {
                                                    if (!editLecturerSearchTerm) return true;
                                                    return l.full_name.toLowerCase().includes(editLecturerSearchTerm.toLowerCase());
                                                })
                                                .map(l => (
                                                    <button
                                                        key={l.id}
                                                        onClick={() => {
                                                            setEditSelectedLecturerId(l.id);
                                                            setEditLecturerSearchTerm(l.full_name + (l.is_homebase === false ? ' (Non-HB)' : ''));
                                                            setShowEditLecturerDropdown(false);
                                                        }}
                                                        className={`w-full text-left px-4 py-2.5 text-sm hover:bg-amber-50 transition-colors flex items-center justify-between ${
                                                            editSelectedLecturerId === l.id ? 'bg-amber-50 text-amber-700 font-medium' : 'text-gray-700'
                                                        }`}
                                                    >
                                                        <span>{l.full_name}</span>
                                                        {l.is_homebase === false && (
                                                            <span className="ml-2 text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded-full">Non-HB</span>
                                                        )}
                                                    </button>
                                                ))}
                                            {allLecturers.filter(l => !editLecturerSearchTerm || l.full_name.toLowerCase().includes(editLecturerSearchTerm.toLowerCase())).length === 0 && (
                                                <div className="px-4 py-3 text-sm text-gray-500 text-center">
                                                    Tidak ada dosen ditemukan
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {/* Warning */}
                                <div className="bg-amber-50 p-3 rounded-lg border border-amber-200">
                                    <div className="flex items-start gap-2">
                                        <AlertCircle className="w-4 h-4 text-amber-600 mt-0.5 flex-shrink-0" />
                                        <div className="text-xs text-amber-700">
                                            <p>Perubahan ini akan memindahkan data presensi ke dosen yang dipilih, termasuk <strong>ID user, nama, dan program studi</strong>-nya.</p>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Modal Footer */}
                            <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex gap-3">
                                <button
                                    onClick={() => { setShowEditAttendanceModal(false); setShowEditLecturerDropdown(false); }}
                                    className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition-colors font-medium"
                                >
                                    Batal
                                </button>
                                <button
                                    onClick={handleSaveEditAttendance}
                                    disabled={savingEditAttendance || !editSelectedLecturerId || editSelectedLecturerId === editingRecord.lecturer_user_id}
                                    className="flex-1 px-4 py-2.5 bg-amber-500 text-white rounded-lg hover:bg-amber-600 disabled:opacity-50 transition-colors flex items-center justify-center gap-2 font-medium"
                                >
                                    {savingEditAttendance ? (
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                    ) : (
                                        <Save className="w-4 h-4" />
                                    )}
                                    {savingEditAttendance ? 'Menyimpan...' : 'Simpan Perubahan'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div >
    );
};

export default FinanceAttendance;
