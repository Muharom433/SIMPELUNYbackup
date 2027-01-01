import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import {
  MessageSquare,
  QrCode,
  Upload,
  Download,
  Send,
  CheckCircle2,
  XCircle,
  RefreshCw,
  LogOut,
  Smartphone,
  FileSpreadsheet,
  Sparkles,
  Clock,
  AlertCircle,
  Loader2,
  Eye,
  Trash2,
  Paperclip,
  Image as ImageIcon,
  FileText,
} from 'lucide-react';
import { useAuthContext } from '../contexts/AuthContext';

const WA_PROXY_BASE = import.meta.env.DEV ? '/api/wa-proxy' : '/.netlify/functions/wa-proxy';

interface WahaSessionInfo {
  name: string;
  status: string;
  me?: {
    id?: string;
    pushName?: string;
  };
}

interface BroadcastErrorItem {
  name?: string;
  phone: string;
  reason?: string;
  error?: string;
}

interface BroadcastJob {
  job_id: string;
  status: 'queued' | 'running' | 'completed';
  sender_name?: string;
  total: number;
  sent: number;
  failed: number;
  progress_pct?: number;
  queue_position?: number;
  errors: BroadcastErrorItem[];
  created_at?: number;
}

interface AttachmentData {
  filename: string;
  mimetype: string;
  size: number;
  dataUrl: string;
}

type ExcelRow = Record<string, string | number | boolean | null | undefined>;

const PHONE_COLUMN_CANDIDATES = [
  'nomor_wa',
  'no_wa',
  'whatsapp',
  'nomor',
  'no_hp',
  'hp',
  'phone',
  'telepon',
  'telp',
  'no',
];

import { wasmNormalizeWaPhone, wasmIsValidWaPhone, wasmClientProof } from '../lib/wasm';

function normalizePhoneDisplay(raw: string): string {
  return wasmNormalizeWaPhone(raw);
}

function isValidPhone(raw: string): boolean {
  return wasmIsValidWaPhone(raw);
}

function sanitizeSessionName(raw?: string): string {
  const cleaned = (raw || 'muharom')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24);
  return cleaned || 'default';
}

async function waFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };
  if (!headers['X-User-Id']) {
    try {
      const cached = localStorage.getItem('faculty_user');
      const parsed = cached ? JSON.parse(cached) : null;
      if (parsed?.id) {
        headers['X-User-Id'] = String(parsed.id);
      }
    } catch {
      // Ignore malformed localStorage cache
    }
  }
  if (headers['X-User-Id']) {
    const proof = await wasmClientProof(headers['X-User-Id'], path);
    if (proof) {
      headers['X-Client-Ts'] = proof.ts;
      headers['X-Client-Proof'] = proof.proof;
    }
  }
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const url = `${WA_PROXY_BASE}?path=${encodeURIComponent(path)}`;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.message || `HTTP ${res.status}`);
  }
  return data as T;
}

const SYSTEM_CREDIT = '_Pesan ini dikirim melalui sistem_';

const WhatsAppBroadcast: React.FC = () => {
  const { user } = useAuthContext();
  const preferredSession = useMemo(
    () => sanitizeSessionName(user?.username || user?.full_name || 'muharom'),
    [user]
  );

  // WA Connection State
  const [activeSessionName, setActiveSessionName] = useState<string>(preferredSession);
  const [sessionInfo, setSessionInfo] = useState<WahaSessionInfo | null>(null);
  const [checkingSession, setCheckingSession] = useState<boolean>(true);
  const [connectingWa, setConnectingWa] = useState<boolean>(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState<boolean>(false);

  // Excel State
  const [fileName, setFileName] = useState<string>('');
  const [excelRows, setExcelRows] = useState<ExcelRow[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [phoneCol, setPhoneCol] = useState<string>('');
  const [isDraggingExcel, setIsDraggingExcel] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Message & Delay State
  const [message, setMessage] = useState<string>(
    'Selamat pagi [nama] dari prodi [prodi],\n\nBerikut informasi terbaru dari kami:'
  );
  const [delayPreset, setDelayPreset] = useState<'safe' | 'extra' | 'fast'>('safe');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [attachment, setAttachment] = useState<AttachmentData | null>(null);
  const [isDraggingAttachment, setIsDraggingAttachment] = useState<boolean>(false);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  // Broadcast Job & Queue State
  const [sending, setSending] = useState<boolean>(false);
  const [jobs, setJobs] = useState<BroadcastJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  // Fetch current WAHA sessions
  const refreshSessions = async (silent = false) => {
    if (!silent) setCheckingSession(true);
    try {
      const res = await waFetch<{ ok: boolean; sessions: WahaSessionInfo[] }>('/api/waha/sessions');
      const list = res.sessions || [];
      // Prefer WORKING session, or matching preferredSession, or first session
      const working = list.find((s) => s.status === 'WORKING');
      const matched = list.find((s) => s.name === preferredSession);
      const chosen = working || matched || list[0] || null;

      if (chosen) {
        setActiveSessionName(chosen.name);
        setSessionInfo(chosen);
        if (chosen.status === 'WORKING') {
          setQrDataUrl(null);
          setConnectingWa(false);
        } else if (chosen.status === 'SCAN_QR_CODE') {
          fetchQrCode(chosen.name);
        }
      } else {
        setSessionInfo(null);
      }
    } catch (err: any) {
      if (!silent) {
        toast.error(`Gagal cek status WhatsApp: ${err.message}`);
      }
    } finally {
      if (!silent) setCheckingSession(false);
    }
  };

  const fetchQrCode = async (sessName: string) => {
    try {
      const res = await waFetch<{ ok: boolean; qr?: string }>(
        `/api/waha/qr?session=${encodeURIComponent(sessName)}`
      );
      if (res.ok && res.qr) {
        setQrDataUrl(res.qr);
      }
    } catch {
      // QR might not be ready yet during startup
    }
  };

  const fetchBroadcastJobs = async () => {
    try {
      const list = await waFetch<BroadcastJob[]>('/api/broadcast');
      setJobs(list || []);
      if (list && list.length > 0 && !selectedJobId) {
        setSelectedJobId(list[0].job_id);
      }
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    refreshSessions();
    fetchBroadcastJobs();
  }, []);

  // Poll QR & status while waiting for scan
  useEffect(() => {
    if (!connectingWa && sessionInfo?.status !== 'SCAN_QR_CODE' && sessionInfo?.status !== 'STARTING') {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const st = await waFetch<{ ok: boolean; session?: WahaSessionInfo }>(
          `/api/waha/status?session=${encodeURIComponent(activeSessionName)}`
        );
        if (st.ok && st.session) {
          setSessionInfo(st.session);
          if (st.session.status === 'WORKING') {
            setQrDataUrl(null);
            setConnectingWa(false);
            toast.success('WhatsApp berhasil terhubung!');
          } else if (st.session.status === 'SCAN_QR_CODE') {
            await fetchQrCode(activeSessionName);
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [connectingWa, sessionInfo?.status, activeSessionName]);

  // Poll broadcast queue & progress whenever any job is queued or running
  const hasActiveQueue = useMemo(
    () => jobs.some((j) => j.status === 'running' || j.status === 'queued'),
    [jobs]
  );

  useEffect(() => {
    if (!hasActiveQueue && !sending) return;
    const timer = setInterval(async () => {
      try {
        const list = await waFetch<BroadcastJob[]>('/api/broadcast');
        setJobs(list || []);
        const stillRunning = (list || []).some(
          (j) => j.status === 'running' || j.status === 'queued'
        );
        if (!stillRunning && sending) {
          setSending(false);
        }
      } catch {
        // ignore transient poll errors
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [hasActiveQueue, sending]);

  const handleConnectWhatsApp = async () => {
    setConnectingWa(true);
    setQrDataUrl(null);
    try {
      const targetName = sessionInfo?.name || preferredSession;
      const res = await waFetch<{ ok: boolean; session?: WahaSessionInfo }>('/api/waha/session/start', {
        method: 'POST',
        body: JSON.stringify({ session: targetName }),
      });
      const sess = res.session;
      const actualName = sess?.name || targetName;
      setActiveSessionName(actualName);
      if (sess) setSessionInfo(sess);
      if (sess?.status === 'WORKING') {
        setConnectingWa(false);
        toast.success('WhatsApp sudah terhubung!');
      } else {
        setTimeout(() => fetchQrCode(actualName), 1200);
      }
    } catch (err: any) {
      setConnectingWa(false);
      toast.error(`Gagal memulai sesi WhatsApp: ${err.message}`);
    }
  };

  const handleLogoutWhatsApp = async () => {
    if (!activeSessionName) return;
    setLoggingOut(true);
    try {
      await waFetch('/api/waha/session/logout', {
        method: 'POST',
        body: JSON.stringify({ session: activeSessionName }),
      });
      setSessionInfo(null);
      setQrDataUrl(null);
      toast.success('WhatsApp diputuskan. Anda bisa scan nomor baru.');
      await refreshSessions(true);
    } catch (err: any) {
      toast.error(`Gagal memutuskan WhatsApp: ${err.message}`);
    } finally {
      setLoggingOut(false);
    }
  };

  // Download template Excel
  const handleDownloadTemplate = () => {
    const sampleData = [
      {
        nama: 'Budi Santoso',
        nomor_wa: '081234567890',
        prodi: 'Teknik Informatika',
        keterangan: 'Mahasiswa',
      },
      {
        nama: 'Siti Aminah',
        nomor_wa: '085712345678',
        prodi: 'Tata Boga',
        keterangan: 'Dosen',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleData);
    ws['!cols'] = [{ wch: 22 }, { wch: 18 }, { wch: 24 }, { wch: 18 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Daftar_Penerima');
    XLSX.writeFile(wb, 'template_broadcast_wa.xlsx');
    toast.success('Template Excel berhasil didownload!');
  };

  // Parse uploaded Excel/CSV
  const handleFileUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        const jsonRows = XLSX.utils.sheet_to_json<ExcelRow>(firstSheet, { defval: '' });

        if (!jsonRows.length) {
          toast.error('File Excel kosong. Pastikan ada minimal 1 baris data.');
          return;
        }

        const cols = Object.keys(jsonRows[0]);
        setColumns(cols);
        setExcelRows(jsonRows);
        setFileName(file.name);

        // Auto-detect phone column
        const detectedPhone =
          cols.find((c) => PHONE_COLUMN_CANDIDATES.includes(c.toLowerCase().trim())) ||
          cols.find((c) => /wa|hp|tel|phone|nomor/i.test(c)) ||
          cols[0];
        setPhoneCol(detectedPhone);

        toast.success(`Berhasil membaca ${jsonRows.length} baris dari ${file.name}`);
      } catch (err: any) {
        toast.error(`Gagal membaca file Excel: ${err.message}`);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleClearExcel = () => {
    setFileName('');
    setExcelRows([]);
    setColumns([]);
    setPhoneCol('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const insertVariable = (colName: string) => {
    const tag = `[${colName}]`;
    const el = textareaRef.current;
    if (!el) {
      setMessage((prev) => prev + tag);
      return;
    }
    const start = el.selectionStart ?? message.length;
    const end = el.selectionEnd ?? message.length;
    const next = message.slice(0, start) + tag + message.slice(end);
    setMessage(next);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    }, 0);
  };

  const validRecipients = useMemo(() => {
    if (!phoneCol) return [];
    return excelRows
      .map((row) => {
        const rawPhone = String(row[phoneCol] ?? '').trim();
        const vars: Record<string, string> = {};
        for (const col of columns) {
          vars[col] = String(row[col] ?? '').trim();
        }
        return {
          phone: rawPhone,
          name: '',
          vars,
          valid: isValidPhone(rawPhone),
        };
      })
      .filter((r) => r.valid);
  }, [excelRows, phoneCol, columns]);

  const invalidCount = excelRows.length - validRecipients.length;

  // Live preview using first valid row (or sample) + locked system credit
  const previewText = useMemo(() => {
    const sampleVars: Record<string, string> =
      validRecipients.length > 0
        ? validRecipients[0].vars
        : { nama: 'Budi Santoso', prodi: 'Teknik Informatika', keterangan: 'Mahasiswa' };

    const lookup: Record<string, string> = {};
    for (const [k, v] of Object.entries(sampleVars)) {
      lookup[k.toLowerCase().trim()] = v;
    }

    const body = message
      .replace(/\{\{([^{}]+)\}\}/g, (m, key) => lookup[String(key).toLowerCase().trim()] ?? m)
      .replace(/\[([^\[\]]+)\]/g, (m, key) => lookup[String(key).toLowerCase().trim()] ?? m)
      .trim();

    return body ? `${body}\n\n${SYSTEM_CREDIT}` : SYSTEM_CREDIT;
  }, [message, validRecipients]);

  const handleAttachmentUpload = (file: File) => {
    const allowed = /\.(pdf|jpe?g|png|webp)$/i.test(file.name) || file.type === 'application/pdf' || file.type.startsWith('image/');
    if (!allowed) {
      toast.error('Format tidak didukung. Pilih foto (.jpg/.png/.webp) atau dokumen (.pdf).');
      return;
    }
    const maxBytes = 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      toast.error('Ukuran lampiran maksimal 10 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = String(e.target?.result || '');
      setAttachment({
        filename: file.name,
        mimetype: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'),
        size: file.size,
        dataUrl,
      });
      toast.success(`Lampiran "${file.name}" siap dikirim!`);
    };
    reader.readAsDataURL(file);
  };

  const handleClearAttachment = () => {
    setAttachment(null);
    if (attachmentInputRef.current) attachmentInputRef.current.value = '';
  };

  const handleSendBroadcast = async () => {
    if (sessionInfo?.status !== 'WORKING') {
      toast.error('Hubungkan WhatsApp Anda dulu di Langkah 1!');
      return;
    }
    if (validRecipients.length === 0) {
      toast.error('Belum ada nomor tujuan yang valid. Upload Excel dulu di Langkah 2.');
      return;
    }
    if (!message.trim() && !attachment) {
      toast.error('Isi pesan atau lampiran tidak boleh kosong.');
      return;
    }

    const delays =
      delayPreset === 'extra'
        ? { min_delay_sec: 10, max_delay_sec: 20 }
        : delayPreset === 'fast'
        ? { min_delay_sec: 3, max_delay_sec: 6 }
        : { min_delay_sec: 5, max_delay_sec: 12 };

    const finalMessage = message.trim()
      ? `${message.trim()}\n\n${SYSTEM_CREDIT}`
      : SYSTEM_CREDIT;

    setSending(true);
    try {
      const created = await waFetch<BroadcastJob>('/api/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          session: activeSessionName,
          sender_name: user?.full_name || 'Admin',
          message: finalMessage,
          recipients: validRecipients.map((r) => ({
            phone: r.phone,
            name: '',
            vars: r.vars,
          })),
          attachment: attachment
            ? {
                filename: attachment.filename,
                mimetype: attachment.mimetype,
                data: attachment.dataUrl,
              }
            : null,
          ...delays,
        }),
      });
      setSelectedJobId(created.job_id);
      await fetchBroadcastJobs();
      setSending(false);
      if (created.status === 'queued' && (created.queue_position || 0) > 0) {
        toast.success(`Masuk Antrean #${created.queue_position} (${created.total} nomor). Akan otomatis dikirim bergantian!`);
      } else {
        toast.success(`Broadcast dimulai untuk ${created.total} nomor!`);
      }
    } catch (err: any) {
      setSending(false);
      toast.error(`Gagal memulai broadcast: ${err.message}`);
    }
  };

  const handleDownloadErrorLog = (targetJob: BroadcastJob) => {
    if (!targetJob.errors || targetJob.errors.length === 0) return;
    const rows = targetJob.errors.map((er, i) => ({
      No: i + 1,
      Nama: er.name || '-',
      Nomor_WA: er.phone,
      Penyebab_Gagal: er.reason || er.error || 'Gagal dikirim',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 6 }, { wch: 24 }, { wch: 18 }, { wch: 40 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Log_Gagal');
    XLSX.writeFile(wb, `log_gagal_broadcast_${targetJob.job_id}.xlsx`);
  };

  const isConnected = sessionInfo?.status === 'WORKING';
  const activeJob = useMemo(
    () => jobs.find((j) => j.job_id === selectedJobId) || jobs[0] || null,
    [jobs, selectedJobId]
  );
  const progressPct =
    activeJob && activeJob.total > 0
      ? activeJob.progress_pct ?? Math.round(((activeJob.sent + activeJob.failed) / activeJob.total) * 100)
      : 0;

  return (
    <div className="w-full space-y-6 pb-12">
      {/* Header */}
      <div className="bg-gradient-to-r from-[#8C5830] via-[#A66D3F] to-[#C48A54] border border-[#DAA06D]/40 rounded-3xl p-6 text-white shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-white/20 rounded-xl backdrop-blur-sm">
              <MessageSquare className="h-8 w-8 text-white" />
            </div>
            <div>
              <h1 className="text-2xl font-bold">Broadcast Pesan WhatsApp</h1>
              <p className="text-emerald-50 text-sm mt-1">
                Kirim pesan massal otomatis ke banyak nomor langsung dari web ini — cukup ikuti 3 langkah mudah di bawah.
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-2 bg-white/15 px-4 py-2 rounded-xl text-sm font-medium self-start sm:self-center">
            <span className={`h-2.5 w-2.5 rounded-full ${isConnected ? 'bg-lime-300 animate-pulse' : 'bg-amber-300'}`} />
            <span>{isConnected ? 'WhatsApp Siap' : 'Perlu Scan QR'}</span>
          </div>
        </div>
      </div>

      {/* Main 2-Column Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Step 1 & Step 2 */}
        <div className="xl:col-span-5 space-y-6 min-w-0">
      {/* LANGKAH 1: HUBUNGKAN WHATSAPP */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-3">
          <div className="flex items-center space-x-3 min-w-0">
            <span className="flex-shrink-0 flex items-center justify-center h-7 w-7 rounded-full bg-emerald-600 text-white text-sm font-bold">
              1
            </span>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-gray-900 truncate">Hubungkan WhatsApp</h2>
              <p className="text-xs text-gray-500 truncate">Scan QR langsung dari web ini</p>
            </div>
          </div>
          <button
            onClick={() => refreshSessions(false)}
            disabled={checkingSession}
            className="flex-shrink-0 cursor-pointer inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-100 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingSession ? 'animate-spin' : ''}`} />
            <span>Cek Status</span>
          </button>
        </div>

        <div className="p-5">
          {checkingSession ? (
            <div className="flex items-center space-x-3 text-gray-500 py-4">
              <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
              <span className="text-sm">Memeriksa koneksi WhatsApp...</span>
            </div>
          ) : isConnected ? (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-emerald-50 border border-emerald-200 rounded-xl p-4">
              <div className="flex items-center space-x-3 min-w-0">
                <div className="p-2.5 bg-emerald-100 rounded-xl flex-shrink-0">
                  <CheckCircle2 className="h-6 w-6 text-emerald-600" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-emerald-900">WhatsApp Terhubung</p>
                  <p className="text-xs text-emerald-700 truncate">
                    <span className="font-semibold">{sessionInfo?.me?.pushName || activeSessionName}</span> •{' '}
                    {sessionInfo?.me?.id?.replace('@c.us', '') || '-'}
                  </p>
                </div>
              </div>
              <button
                onClick={handleLogoutWhatsApp}
                disabled={loggingOut}
                className="flex-shrink-0 cursor-pointer inline-flex items-center justify-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 bg-white border border-red-200 rounded-xl hover:bg-red-50 transition-colors whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>{loggingOut ? 'Memutuskan...' : 'Putuskan'}</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
              <div className="space-y-4">
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900">
                  <p className="font-bold flex items-center space-x-2">
                    <Smartphone className="h-4 w-4" />
                    <span>Cara Menghubungkan WhatsApp:</span>
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 mt-2 text-amber-800">
                    <li>Klik tombol <strong>Hubungkan & Munculkan QR</strong> di bawah.</li>
                    <li>Buka aplikasi <strong>WhatsApp</strong> di HP Anda.</li>
                    <li>Ketuk <strong>Titik Tiga (⋮) / Pengaturan</strong> → <strong>Perangkat Tertaut</strong> → <strong>Tautkan Perangkat</strong>.</li>
                    <li>Arahkan kamera HP ke QR Code di samping.</li>
                  </ol>
                </div>

                <button
                  onClick={handleConnectWhatsApp}
                  disabled={connectingWa}
                  className="w-full sm:w-auto inline-flex items-center justify-center space-x-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl shadow-md transition-all disabled:opacity-60"
                >
                  {connectingWa ? (
                    <>
                      <Loader2 className="h-5 w-5 animate-spin" />
                      <span>Menyiapkan QR Code...</span>
                    </>
                  ) : (
                    <>
                      <QrCode className="h-5 w-5" />
                      <span>Hubungkan & Munculkan QR</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-col items-center justify-center p-6 bg-gray-50 border-2 border-dashed border-gray-300 rounded-2xl min-h-[240px]">
                {qrDataUrl ? (
                  <div className="text-center space-y-3">
                    <img
                      src={qrDataUrl}
                      alt="QR WhatsApp"
                      className="w-52 h-52 mx-auto rounded-xl border border-gray-200 bg-white p-2 shadow-sm"
                    />
                    <p className="text-xs text-gray-500 animate-pulse">
                      Menunggu Anda scan dari HP... (otomatis terdeteksi)
                    </p>
                  </div>
                ) : connectingWa ? (
                  <div className="text-center space-y-2 text-gray-500">
                    <Loader2 className="h-10 w-10 animate-spin text-emerald-600 mx-auto" />
                    <p className="text-sm font-medium">Membuat sesi WhatsApp...</p>
                  </div>
                ) : (
                  <div className="text-center space-y-2 text-gray-400">
                    <QrCode className="h-12 w-12 mx-auto" />
                    <p className="text-sm">QR Code akan muncul di sini</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* LANGKAH 2: UPLOAD EXCEL */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-3">
          <div className="flex items-center space-x-3 min-w-0">
            <span className="flex-shrink-0 flex items-center justify-center h-7 w-7 rounded-full bg-emerald-600 text-white text-sm font-bold">
              2
            </span>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-gray-900">Daftar Nomor (Excel)</h2>
              <p className="text-xs text-gray-500">Upload daftar penerima dari file Excel</p>
            </div>
          </div>

          <button
            onClick={handleDownloadTemplate}
            title="Download contoh format Excel (.xlsx)"
            className="flex-shrink-0 cursor-pointer inline-flex items-center space-x-1.5 px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300 rounded-xl text-xs font-bold transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <span>Template</span>
            <Download className="h-3.5 w-3.5 text-emerald-600" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Scannable UX Tip Box (placed right in the eye path before upload) */}
          <div className="flex items-start space-x-3 bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-950">
            <AlertCircle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold">Aturan Kolom Excel (Bebas Custom):</p>
              <p className="text-amber-900 leading-relaxed">
                Cukup wajib ada <strong>Nomor WA</strong>. Anda bebas menambah kolom apa saja di Excel (misal: <strong>nama</strong>, <strong>prodi</strong>, <strong>nim</strong>) — otomatis terbaca sebagai tombol <code>[variabel]</code> di Langkah 3.
              </p>
            </div>
          </div>

          {!excelRows.length ? (
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingExcel(true);
              }}
              onDragLeave={() => setIsDraggingExcel(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingExcel(false);
                const f = e.dataTransfer.files?.[0];
                if (f) {
                  if (!/\.(xlsx|xls|csv)$/i.test(f.name)) {
                    toast.error('Format harus .xlsx, .xls, atau .csv');
                    return;
                  }
                  handleFileUpload(f);
                }
              }}
              className={`flex flex-col items-center justify-center p-7 border-2 border-dashed rounded-2xl cursor-pointer transition-all text-center ${
                isDraggingExcel
                  ? 'border-emerald-500 bg-emerald-50 scale-[1.01] shadow-md'
                  : 'border-emerald-300 bg-emerald-50/40 hover:bg-emerald-50 hover:border-emerald-500'
              }`}
            >
              <div className={`p-3 rounded-2xl mb-3 ${isDraggingExcel ? 'bg-emerald-100' : 'bg-white shadow-sm border border-emerald-200'}`}>
                <FileSpreadsheet className="h-9 w-9 text-emerald-600" />
              </div>
              <p className="text-sm sm:text-base font-bold text-emerald-950">
                {isDraggingExcel
                  ? 'Lepaskan file Excel di sini...'
                  : 'Geser & lepas file Excel ke sini, atau klik untuk memilih'}
              </p>
              <span className="mt-2 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white border border-emerald-200 text-emerald-700">
                XLSX • XLS • CSV
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUpload(f);
                }}
              />
            </label>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-emerald-50 border border-emerald-200 rounded-xl p-4">
                <div className="flex items-center space-x-3 min-w-0">
                  <FileSpreadsheet className="h-7 w-7 text-emerald-600 flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-emerald-950 truncate">{fileName}</p>
                    <p className="text-xs text-emerald-800">
                      Total: <strong>{excelRows.length}</strong> baris • Valid:{' '}
                      <strong className="text-emerald-700">{validRecipients.length}</strong>
                      {invalidCount > 0 && (
                        <span className="text-red-600"> • Tidak valid: {invalidCount}</span>
                      )}
                    </p>
                  </div>
                </div>
                <button
                  onClick={handleClearExcel}
                  className="flex-shrink-0 cursor-pointer inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Ganti File</span>
                </button>
              </div>

              {/* Column mapping (only phone column needed) */}
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 space-y-2">
                <label className="block text-xs font-semibold text-gray-700">
                  Pilih Kolom Nomor WhatsApp
                </label>
                <select
                  value={phoneCol}
                  onChange={(e) => setPhoneCol(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm cursor-pointer focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                >
                  {columns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-gray-500">
                  Kolom lain otomatis menjadi tombol variabel <code>[nama_kolom]</code> di Langkah 3.
                </p>
              </div>

              {/* Preview Table (first 5 rows) */}
              <div className="overflow-x-auto border border-gray-200 rounded-xl">
                <table className="min-w-full divide-y divide-gray-200 text-xs">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">#</th>
                      {columns.map((c) => (
                        <th key={c} className="px-3 py-2 text-left font-semibold text-gray-600">
                          {c}
                        </th>
                      ))}
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">Status Nomor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {excelRows.slice(0, 5).map((row, idx) => {
                      const rawP = String(row[phoneCol] ?? '');
                      const ok = isValidPhone(rawP);
                      return (
                        <tr key={idx}>
                          <td className="px-3 py-2 text-gray-500">{idx + 1}</td>
                          {columns.map((c) => (
                            <td key={c} className="px-3 py-2 text-gray-800 whitespace-nowrap">
                              {String(row[c] ?? '')}
                            </td>
                          ))}
                          <td className="px-3 py-2 whitespace-nowrap">
                            {ok ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700">
                                Valid ({normalizePhoneDisplay(rawP)})
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700">
                                Tidak valid
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {excelRows.length > 5 && (
                  <div className="px-3 py-2 bg-gray-50 text-xs text-gray-500 border-t border-gray-200">
                    Menampilkan 5 dari {excelRows.length} baris data.
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
        </div>

        {/* RIGHT COLUMN: Step 3 */}
        <div className="xl:col-span-7 min-w-0">
      {/* LANGKAH 3: TULIS PESAN & KIRIM */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center space-x-3">
          <span className="flex-shrink-0 flex items-center justify-center h-7 w-7 rounded-full bg-indigo-600 text-white text-sm font-bold">
            3
          </span>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-gray-900 truncate">Tulis Pesan & Kirim Broadcast</h2>
            <p className="text-xs text-gray-500 truncate">
              Klik tombol variabel untuk memasukkan data kolom Excel ke pesan
            </p>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {/* Variable Chips */}
          <div>
            <p className="text-xs font-semibold text-gray-600 mb-2 flex items-center space-x-1">
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              <span>Klik untuk menyisipkan data dari Excel ke dalam pesan:</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {(columns.length > 0 ? columns : ['nama', 'prodi', 'keterangan']).map((col) => (
                <button
                  key={col}
                  type="button"
                  onClick={() => insertVariable(col)}
                  className="cursor-pointer px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-semibold transition-colors"
                >
                  + [{col}]
                </button>
              ))}
            </div>
            <p className="text-[11px] text-gray-500 mt-1.5">
              Butuh variabel lain? Kolomnya <strong>custom</strong>—tinggal tambahkan kolom baru di file Excel Anda, nanti tombolnya otomatis muncul di sini.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Message Editor */}
            <div className="space-y-4 min-w-0">
              <div>
                <label className="block text-sm font-semibold text-gray-800 mb-1.5">Isi Pesan WhatsApp</label>
                <textarea
                  ref={textareaRef}
                  rows={6}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Contoh: Selamat pagi [nama] dari prodi [prodi]..."
                  className="w-full p-3.5 border border-gray-300 rounded-t-xl text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 block"
                />
                <div className="px-3.5 py-2 bg-gray-100 border border-t-0 border-gray-300 rounded-b-xl text-xs text-gray-600 flex items-center justify-between gap-2 select-none">
                  <span className="italic">Pesan ini dikirim melalui sistem</span>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 flex-shrink-0">
                    Otomatis (Terkunci)
                  </span>
                </div>
              </div>

              {/* Attachment Dropzone (PDF / Image - Red Theme) */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-gray-700 flex items-center space-x-1">
                  <Paperclip className="h-3.5 w-3.5 text-rose-500" />
                  <span>Lampiran Foto atau PDF (Opsional)</span>
                </label>
                {!attachment ? (
                  <label
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingAttachment(true);
                    }}
                    onDragLeave={() => setIsDraggingAttachment(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingAttachment(false);
                      const f = e.dataTransfer.files?.[0];
                      if (f) handleAttachmentUpload(f);
                    }}
                    className={`flex flex-col items-center justify-center p-4 border-2 border-dashed rounded-2xl cursor-pointer transition-all text-center ${
                      isDraggingAttachment
                        ? 'border-rose-500 bg-rose-50 scale-[1.01] shadow-md'
                        : 'border-rose-300 bg-rose-50/40 hover:bg-rose-50 hover:border-rose-500'
                    }`}
                  >
                    <div className={`p-2 rounded-xl mb-1.5 ${isDraggingAttachment ? 'bg-rose-100' : 'bg-white shadow-sm border border-rose-200'}`}>
                      <FileText className="h-5 w-5 text-rose-600" />
                    </div>
                    <p className="text-xs font-bold text-rose-950">
                      {isDraggingAttachment
                        ? 'Lepaskan Foto atau PDF di sini...'
                        : 'Geser & lepas Foto / PDF, atau klik upload'}
                    </p>
                    <span className="mt-1 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white border border-rose-200 text-rose-700">
                      PDF • JPG • PNG • WEBP (Maks. 10 MB)
                    </span>
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      accept=".pdf,image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleAttachmentUpload(f);
                      }}
                    />
                  </label>
                ) : (
                  <div className="flex items-center justify-between bg-rose-50 border border-rose-200 rounded-xl px-3 py-2.5">
                    <div className="flex items-center space-x-2.5 min-w-0">
                      {attachment.mimetype.startsWith('image/') ? (
                        <ImageIcon className="h-5 w-5 text-rose-600 flex-shrink-0" />
                      ) : (
                        <FileText className="h-5 w-5 text-rose-600 flex-shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-rose-950 truncate">{attachment.filename}</p>
                        <p className="text-[11px] text-rose-700">
                          {(attachment.size / 1024).toFixed(1)} KB
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleClearAttachment}
                      className="cursor-pointer p-1.5 text-rose-600 hover:bg-rose-100 rounded-lg transition-colors flex-shrink-0"
                      title="Hapus lampiran"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1.5 flex items-center space-x-1">
                  <Clock className="h-3.5 w-3.5 text-gray-500" />
                  <span>Kecepatan Kirim (Jeda Aman)</span>
                </label>
                <select
                  value={delayPreset}
                  onChange={(e) => setDelayPreset(e.target.value as 'safe' | 'extra' | 'fast')}
                  className="w-full px-3 py-2.5 bg-white border border-gray-300 rounded-xl text-xs sm:text-sm font-medium text-gray-800 cursor-pointer focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                >
                  <option value="safe">Aman (5–12 dtk/pesan • Rekomendasi)</option>
                  <option value="extra">Ekstra Aman (10–20 dtk/pesan • &gt;100 nomor)</option>
                  <option value="fast">Cepat (3–6 dtk/pesan • &lt;20 nomor)</option>
                </select>
              </div>
            </div>

            {/* Live Preview */}
            <div className="space-y-2 min-w-0">
              <label className="block text-sm font-semibold text-gray-800 flex items-center space-x-1.5">
                <Eye className="h-4 w-4 text-emerald-600" />
                <span>Pratinjau Pesan (Penerima Pertama)</span>
              </label>
              <div className="bg-[#efeae2] rounded-xl p-4 min-h-[240px] border border-gray-200 flex flex-col justify-start overflow-hidden">
                <div className="bg-[#d9fdd3] text-gray-900 text-sm rounded-xl rounded-tr-none p-3.5 shadow-sm max-w-full sm:max-w-[92%] self-end whitespace-pre-wrap break-words space-y-2">
                  {attachment && attachment.mimetype.startsWith('image/') && (
                    <img
                      src={attachment.dataUrl}
                      alt={attachment.filename}
                      className="max-h-40 rounded-lg object-cover border border-emerald-200"
                    />
                  )}
                  {attachment && !attachment.mimetype.startsWith('image/') && (
                    <div className="flex items-center space-x-2 bg-white/80 px-3 py-2 rounded-lg border border-rose-200 text-xs font-semibold text-gray-800">
                      <FileText className="h-4 w-4 text-rose-600 flex-shrink-0" />
                      <span className="truncate">{attachment.filename}</span>
                    </div>
                  )}
                  <div>
                    {previewText ? (
                      previewText.split('\n').map((line, lineIdx) => (
                        <React.Fragment key={lineIdx}>
                          {line.split(/(_[^_]+_|\*[^*]+\*)/g).map((part, pIdx) => {
                            if (part.startsWith('_') && part.endsWith('_') && part.length > 2) {
                              return <em key={pIdx} className="italic text-gray-600">{part.slice(1, -1)}</em>;
                            }
                            if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
                              return <strong key={pIdx} className="font-bold">{part.slice(1, -1)}</strong>;
                            }
                            return <React.Fragment key={pIdx}>{part}</React.Fragment>;
                          })}
                          {lineIdx < previewText.split('\n').length - 1 && <br />}
                        </React.Fragment>
                      ))
                    ) : (
                      <span className="text-gray-400 italic">Pesan masih kosong...</span>
                    )}
                  </div>
                </div>
              </div>
              <p className="text-xs text-gray-500">
                * Variabel seperti <code>[nama]</code> otomatis berubah sesuai isi tiap baris Excel.
              </p>
            </div>
          </div>

          {/* Readiness Hint */}
          <div className="text-xs text-gray-600 pt-1 space-y-1">
            {!isConnected ? (
              <span className="inline-flex items-center text-amber-700 font-medium">
                <AlertCircle className="h-4 w-4 mr-1.5 flex-shrink-0" />
                Selesaikan Langkah 1 (Scan QR WhatsApp) sebelum mengirim.
              </span>
            ) : validRecipients.length === 0 ? (
              <span className="inline-flex items-center text-amber-700 font-medium">
                <AlertCircle className="h-4 w-4 mr-1.5 flex-shrink-0" />
                Upload file Excel pada Langkah 2 untuk mengisi daftar nomor tujuan.
              </span>
            ) : hasActiveQueue ? (
              <span className="inline-flex items-center text-blue-700 font-medium">
                <Clock className="h-4 w-4 mr-1.5 flex-shrink-0" />
                Sedang ada broadcast aktif — kiriman Anda akan otomatis masuk antrean dan diproses berurutan.
              </span>
            ) : (
              <span className="inline-flex items-center text-emerald-700 font-medium">
                <CheckCircle2 className="h-4 w-4 mr-1.5 flex-shrink-0" />
                Siap mengirim ke {validRecipients.length} nomor WhatsApp valid.
              </span>
            )}
          </div>
        </div>

        {/* Full-Width Flush Submit Button */}
        <button
          onClick={handleSendBroadcast}
          disabled={sending || !isConnected || validRecipients.length === 0 || (!message.trim() && !attachment)}
          className="w-full cursor-pointer inline-flex items-center justify-center space-x-2 px-6 py-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-base font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {sending ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Memasukkan ke Antrean...</span>
            </>
          ) : hasActiveQueue ? (
            <>
              <Clock className="h-5 w-5" />
              <span>Masuk Antrean Broadcast ({validRecipients.length} Nomor)</span>
            </>
          ) : (
            <>
              <Send className="h-5 w-5" />
              <span>Kirim Broadcast Sekarang ({validRecipients.length} Nomor)</span>
            </>
          )}
        </button>
      </div>

      {/* Live Queue, Percentage Progress & Failure Log Card */}
      {activeJob && (
        <div className="mt-6 bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-gray-900">Monitor Antrean & Log Pengiriman</h3>
              <p className="text-xs text-gray-500">
                Sistem antrean otomatis mencegah bentrok jika ada beberapa user mengirim bersamaan
              </p>
            </div>
            <span
              className={`px-3 py-1 rounded-full text-xs font-bold flex-shrink-0 ${
                activeJob.status === 'completed'
                  ? 'bg-emerald-100 text-emerald-700'
                  : activeJob.status === 'running'
                  ? 'bg-blue-100 text-blue-700 animate-pulse'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {activeJob.status === 'completed'
                ? 'Selesai (100%)'
                : activeJob.status === 'running'
                ? `Mengirim (${progressPct}%)`
                : `Antrean #${activeJob.queue_position || 1}`}
            </span>
          </div>

          <div className="p-5 space-y-5">
            {/* Selected Job Progress */}
            <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-gray-900 truncate">
                    Job #{activeJob.job_id} {activeJob.sender_name ? `• ${activeJob.sender_name}` : ''}
                  </p>
                  <p className="text-xs text-gray-500">
                    {activeJob.sent + activeJob.failed} dari {activeJob.total} pesan diproses
                  </p>
                </div>
                <span className="text-2xl font-extrabold text-emerald-600 flex-shrink-0">
                  {progressPct}%
                </span>
              </div>

              <div className="w-full bg-gray-200 rounded-full h-3.5 overflow-hidden">
                <div
                  className={`h-3.5 rounded-full transition-all duration-500 ${
                    activeJob.status === 'queued' ? 'bg-amber-400' : 'bg-emerald-600'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              <div className="flex flex-wrap gap-4 text-xs font-semibold pt-1">
                <span className="text-gray-700">Total: {activeJob.total}</span>
                <span className="text-emerald-700 flex items-center">
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Terkirim: {activeJob.sent}
                </span>
                <span className="text-red-600 flex items-center">
                  <XCircle className="h-3.5 w-3.5 mr-1" /> Tidak Terkirim: {activeJob.failed}
                </span>
              </div>
            </div>

            {/* Failure Log Table */}
            {activeJob.errors && activeJob.errors.length > 0 && (
              <div className="border border-red-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-red-50 border-b border-red-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <p className="text-xs font-bold text-red-900">
                    Log Pesan Tidak Terkirim ({activeJob.errors.length} Nomor)
                  </p>
                  <button
                    type="button"
                    onClick={() => handleDownloadErrorLog(activeJob)}
                    className="cursor-pointer inline-flex items-center space-x-1.5 px-3 py-1.5 bg-white hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-xs font-semibold self-start sm:self-auto"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download Log (.xlsx)</span>
                  </button>
                </div>
                <div className="max-h-56 overflow-y-auto overflow-x-auto bg-white">
                  <table className="min-w-full divide-y divide-red-100 text-xs">
                    <thead className="bg-red-50/50">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold text-red-900">#</th>
                        <th className="px-3 py-2 text-left font-semibold text-red-900">Nama</th>
                        <th className="px-3 py-2 text-left font-semibold text-red-900">Nomor WA</th>
                        <th className="px-3 py-2 text-left font-semibold text-red-900">Alasan Gagal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-red-100">
                      {activeJob.errors.map((er, i) => (
                        <tr key={i} className="hover:bg-red-50/30">
                          <td className="px-3 py-2 text-gray-500">{i + 1}</td>
                          <td className="px-3 py-2 font-semibold text-gray-900 whitespace-nowrap">
                            {er.name || '-'}
                          </td>
                          <td className="px-3 py-2 text-gray-700 whitespace-nowrap">{er.phone}</td>
                          <td className="px-3 py-2 text-red-700">{er.reason || er.error}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Queue List (when multiple broadcasts exist) */}
            {jobs.length > 1 && (
              <div className="space-y-2">
                <p className="text-xs font-bold text-gray-700">Daftar Antrean & Riwayat Terbaru:</p>
                <div className="divide-y divide-gray-200 border border-gray-200 rounded-xl overflow-hidden">
                  {jobs.slice(0, 6).map((j) => {
                    const pct = j.progress_pct ?? Math.round(((j.sent + j.failed) / (j.total || 1)) * 100);
                    const isSel = j.job_id === activeJob.job_id;
                    return (
                      <button
                        key={j.job_id}
                        type="button"
                        onClick={() => setSelectedJobId(j.job_id)}
                        className={`w-full cursor-pointer px-4 py-2.5 flex items-center justify-between gap-3 text-left text-xs transition-colors ${
                          isSel ? 'bg-blue-50' : 'bg-white hover:bg-gray-50'
                        }`}
                      >
                        <div className="min-w-0">
                          <span className="font-bold text-gray-900">#{j.job_id}</span>
                          {j.sender_name && <span className="text-gray-600"> • {j.sender_name}</span>}
                          <span className="text-gray-500"> ({j.sent}/{j.total} terkirim, {j.failed} gagal)</span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold flex-shrink-0 ${
                            j.status === 'completed'
                              ? 'bg-emerald-100 text-emerald-700'
                              : j.status === 'running'
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {j.status === 'completed'
                            ? '100% Selesai'
                            : j.status === 'running'
                            ? `${pct}% Jalan`
                            : `Antrean #${j.queue_position || 1}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
        </div>
      </div>
    </div>
  );
};

export default WhatsAppBroadcast;
