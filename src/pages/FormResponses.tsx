import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
    FileText,
    ArrowLeft,
    Search,
    Filter,
    Download,
    Trash2,
    Eye,
    RefreshCw,
    Calendar,
    Users,
    Building,
    GraduationCap,
    X,
    ChevronDown,
    ChevronUp,
    Printer,
    FileDown,
    Wrench,
    AlertTriangle,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../contexts/LanguageContext';
import { Form, FormField, FormResponseWithValues } from '../types/form';
import toast from 'react-hot-toast';
import { format } from 'date-fns';

interface Department {
    id: string;
    name: string;
}

interface StudyProgram {
    id: string;
    name: string;
}

const FormResponses: React.FC = () => {
    const { id: formId } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { profile } = useAuth();
    const { getText } = useLanguage();

    const PAGE_SIZE = 25;
    const [form, setForm] = useState<Form | null>(null);
    const [fields, setFields] = useState<FormField[]>([]);
    const [responses, setResponses] = useState<FormResponseWithValues[]>([]);
    const [totalCount, setTotalCount] = useState<number>(0);
    const [page, setPage] = useState<number>(0);
    const [loading, setLoading] = useState(true);
    const [fetchingResponses, setFetchingResponses] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [departmentFilter, setDepartmentFilter] = useState<string>('all');
    const [studyProgramFilter, setStudyProgramFilter] = useState<string>('all');
    const [dateFrom, setDateFrom] = useState<string>('');
    const [dateTo, setDateTo] = useState<string>('');
    const [departments, setDepartments] = useState<Department[]>([]);
    const [studyPrograms, setStudyPrograms] = useState<StudyProgram[]>([]);
    const [selectedResponse, setSelectedResponse] = useState<FormResponseWithValues | null>(null);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);
    const [hasOrphanedData, setHasOrphanedData] = useState(false);
    const [repairMapping, setRepairMapping] = useState<Record<string, string>>({});
    const [repairing, setRepairing] = useState(false);
    const printRef = useRef<HTMLDivElement>(null);

    // Debounce search input (400ms)
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(searchTerm.trim());
            setPage(0);
        }, 400);
        return () => clearTimeout(timer);
    }, [searchTerm]);

    // Reset page when filters change
    useEffect(() => {
        setPage(0);
    }, [departmentFilter, studyProgramFilter, dateFrom, dateTo]);

    // Load form & filter metadata once
    useEffect(() => {
        if (formId) {
            loadMetadata();
        }
    }, [formId]);

    // Load paginated responses whenever page / debounced search / filters change
    useEffect(() => {
        if (formId && fields.length >= 0 && form) {
            loadResponses();
        }
    }, [formId, form, page, debouncedSearch, departmentFilter, studyProgramFilter, dateFrom, dateTo]);

    const loadMetadata = async () => {
        try {
            setLoading(true);
            const [{ data: formData, error: formError }, { data: fieldsData, error: fieldsError }, { data: deptsData }, { data: prodiData }] = await Promise.all([
                supabase.from('forms').select('*').eq('id', formId).single(),
                supabase.from('form_fields').select('*').eq('form_id', formId).order('field_order'),
                supabase.from('departments').select('id, name'),
                supabase.from('study_programs').select('id, name').eq('status', 'show'),
            ]);

            if (formError) throw formError;
            if (fieldsError) throw fieldsError;

            setForm(formData);
            setFields(fieldsData || []);
            setDepartments(deptsData || []);
            setStudyPrograms(prodiData || []);
        } catch (error: any) {
            toast.error(getText('Failed to load form metadata', 'Gagal memuat data formulir'));
        } finally {
            setLoading(false);
        }
    };

    const loadData = () => loadResponses();

    const loadResponses = async () => {
        try {
            setFetchingResponses(true);
            const from = page * PAGE_SIZE;
            const to = from + PAGE_SIZE - 1;

            let query = supabase
                .from('form_responses')
                .select(`
          *,
          values:form_response_values(*),
          department:departments(name),
          study_program:study_programs(name)
        `, { count: 'exact' })
                .eq('form_id', formId)
                .order('submitted_at', { ascending: false })
                .range(from, to);

            if (debouncedSearch) {
                const safe = debouncedSearch.replace(/[%_]/g, ' ').trim();
                if (safe) {
                    query = query.ilike('search_text', `%${safe}%`);
                }
            }
            if (departmentFilter !== 'all') {
                query = query.eq('department_id', departmentFilter);
            }
            if (studyProgramFilter !== 'all') {
                query = query.eq('study_program_id', studyProgramFilter);
            }
            if (dateFrom) {
                query = query.gte('submitted_at', new Date(dateFrom).toISOString());
            }
            if (dateTo) {
                query = query.lte('submitted_at', new Date(dateTo + 'T23:59:59').toISOString());
            }

            const { data: responsesData, count, error: responsesError } = await query;

            if (responsesError) throw responsesError;
            setTotalCount(count || 0);

            // Auto-recovery remap for any legacy orphaned field_ids
            let fixedResponses = responsesData || [];
            let detectedRemap: Record<string, string> = {};

            if (fields.length > 0 && fixedResponses.length > 0) {
                const currentFieldIds = new Set(fields.map((f: any) => f.id));
                const sortedByOldest = [...fixedResponses].sort(
                    (a: any, b: any) => new Date(a.submitted_at).getTime() - new Date(b.submitted_at).getTime()
                );
                const orphanedIdsOrdered: string[] = [];
                const seenOrphan = new Set<string>();
                for (const r of sortedByOldest) {
                    const sortedValues = [...(r.values || [])].sort((a: any, b: any) =>
                        a.id < b.id ? -1 : 1
                    );
                    for (const v of sortedValues) {
                        if (!currentFieldIds.has(v.field_id) && !seenOrphan.has(v.field_id)) {
                            orphanedIdsOrdered.push(v.field_id);
                            seenOrphan.add(v.field_id);
                        }
                    }
                    if (orphanedIdsOrdered.length > 0) break;
                }

                if (orphanedIdsOrdered.length > 0) {
                    const sortedCurrentFields = [...fields].sort(
                        (a: any, b: any) => a.field_order - b.field_order
                    );
                    orphanedIdsOrdered.forEach((orphanId, idx) => {
                        if (sortedCurrentFields[idx]) {
                            detectedRemap[orphanId] = sortedCurrentFields[idx].id;
                        }
                    });

                    fixedResponses = fixedResponses.map((r: any) => ({
                        ...r,
                        values: (r.values || []).map((v: any) => ({
                            ...v,
                            field_id: detectedRemap[v.field_id] ?? v.field_id,
                        })),
                    }));

                    setHasOrphanedData(true);
                    setRepairMapping(detectedRemap);
                } else {
                    setHasOrphanedData(false);
                    setRepairMapping({});
                }
            }

            setResponses(fixedResponses);
        } catch (error: any) {
            toast.error(getText('Failed to load responses', 'Gagal memuat respons'));
        } finally {
            setFetchingResponses(false);
        }
    };

    const filteredResponses = responses;
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

    // Get field value from response (with answers_snapshot fallback like Google Sheets)
    const getFieldValue = (response: FormResponseWithValues, fieldId: string): string => {
        const value = response.values?.find((v) => v.field_id === fieldId);
        if (value) {
            if (value.signature_data) return '__SIGNATURE__';
            if (value.value_array && value.value_array.length > 0) return value.value_array.join(', ');
            if (value.value) return value.value;
        }
        const field = fields.find((f) => f.id === fieldId);
        const snapVal = field ? (response as any).answers_snapshot?.[field.label] : undefined;
        if (typeof snapVal === 'string' && snapVal) {
            if (snapVal.startsWith('data:image/')) return '__SIGNATURE__';
            return snapVal;
        }
        return '-';
    };

    // Get signature data for a field (with answers_snapshot fallback)
    const getSignatureData = (response: FormResponseWithValues, fieldId: string): string | null => {
        const value = response.values?.find((v) => v.field_id === fieldId);
        if (value?.signature_data) return value.signature_data;
        const field = fields.find((f) => f.id === fieldId);
        const snapVal = field ? (response as any).answers_snapshot?.[field.label] : undefined;
        if (typeof snapVal === 'string' && snapVal.startsWith('data:image/')) {
            return snapVal;
        }
        return null;
    };

    // Repair orphaned field_ids permanently in DB
    const handleRepairOrphanedData = async () => {
        if (Object.keys(repairMapping).length === 0) return;
        try {
            setRepairing(true);
            // Untuk setiap old field_id → new field_id, UPDATE di form_response_values
            for (const [oldFieldId, newFieldId] of Object.entries(repairMapping)) {
                const { error } = await supabase
                    .from('form_response_values')
                    .update({ field_id: newFieldId })
                    .eq('field_id', oldFieldId);
                if (error) throw error;
            }
            toast.success(getText('Data berhasil diperbaiki secara permanen!', 'Data berhasil diperbaiki secara permanen!'));
            setHasOrphanedData(false);
            setRepairMapping({});
            // Reload data untuk konfirmasi
            await loadData();
        } catch (error: any) {
            console.error('Repair error:', error);
            toast.error(getText('Gagal memperbaiki data: ' + error.message, 'Gagal memperbaiki data: ' + error.message));
        } finally {
            setRepairing(false);
        }
    };

    // Delete response
    const handleDelete = async (responseId: string) => {
        try {
            const { error } = await supabase.from('form_responses').delete().eq('id', responseId);
            if (error) throw error;

            setResponses((prev) => prev.filter((r) => r.id !== responseId));
            setShowDeleteConfirm(null);
            toast.success(getText('Response deleted', 'Respons dihapus'));
        } catch (error: any) {
            toast.error(getText('Failed to delete response', 'Gagal menghapus respons'));
        }
    };

    // Export to PDF
    const exportToPDF = async () => {
        try {
            setExporting(true);

            // Create printable content
            const printWindow = window.open('', '_blank');
            if (!printWindow) {
                toast.error(getText('Please allow popups to export PDF', 'Izinkan popup untuk export PDF'));
                return;
            }

            const displayFields = fields.filter(f => !['header', 'paragraph'].includes(f.field_type));

            const esc = (str: unknown) =>
                String(str ?? '')
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;')
                    .replace(/'/g, '&#39;');

            const html = `
        <!DOCTYPE html>
        <html>
        <head>
          <title>${esc(form?.title || 'Form Responses')}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 20px; }
            h1 { font-size: 24px; margin-bottom: 5px; }
            h2 { font-size: 14px; color: #666; margin-bottom: 20px; }
            .filters { font-size: 12px; color: #888; margin-bottom: 15px; }
            table { width: 100%; border-collapse: collapse; font-size: 11px; }
            th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
            th { background-color: #f5f5f5; font-weight: bold; }
            tr:nth-child(even) { background-color: #fafafa; }
            .footer { margin-top: 20px; font-size: 11px; color: #888; text-align: center; }
            @media print {
              body { padding: 0; }
              @page { margin: 1cm; }
            }
          </style>
        </head>
        <body>
          <h1>${esc(form?.title || 'Form Responses')}</h1>
          <h2>${esc(form?.description || '')}</h2>
          <div class="filters">
            ${departmentFilter !== 'all' ? `Department: ${esc(departments.find(d => d.id === departmentFilter)?.name || '-')} | ` : ''}
            ${studyProgramFilter !== 'all' ? `Study Program: ${esc(studyPrograms.find(s => s.id === studyProgramFilter)?.name || '-')} | ` : ''}
            ${dateFrom ? `From: ${esc(dateFrom)} | ` : ''}
            ${dateTo ? `To: ${esc(dateTo)} | ` : ''}
            Total: ${filteredResponses.length} responses
          </div>
          <table>
            <thead>
              <tr>
                <th>No</th>
                ${displayFields.map(f => `<th>${esc(f.label)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${filteredResponses.map((response, index) => `
                <tr>
                  <td>${index + 1}</td>
                  ${displayFields.map(f => {
                if (f.field_type === 'signature') {
                    const sigData = getSignatureData(response, f.id);
                    const safeSig = sigData && sigData.startsWith('data:image/') ? sigData : '';
                    return safeSig ? `<td><img src="${esc(safeSig)}" style="max-height:40px;max-width:100px;" /></td>` : '<td>-</td>';
                }
                return `<td>${esc(getFieldValue(response, f.id))}</td>`;
            }).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
          <div class="footer">
            Exported on ${format(new Date(), 'dd MMMM yyyy HH:mm')} | SIMPEL UNY
          </div>
          <script>
            window.onload = function() { window.print(); }
          </script>
        </body>
        </html>
      `;

            printWindow.document.write(html);
            printWindow.document.close();

            toast.success(getText('PDF export ready', 'Export PDF siap'));
        } catch (error: any) {
            toast.error(getText('Failed to export PDF', 'Gagal export PDF'));
        } finally {
            setExporting(false);
        }
    };

    // Export to CSV
    const exportToCSV = () => {
        try {
            const displayFields = fields.filter(f => !['header', 'paragraph'].includes(f.field_type));

            // Headers
            const headers = ['No', 'Nama', 'Email', 'Phone', 'Department', 'Study Program', 'Submitted At', ...displayFields.map(f => f.label)];

            // Rows
            const rows = filteredResponses.map((response, index) => [
                index + 1,
                response.respondent_name || response.respondent?.full_name || '',
                response.respondent_email || '',
                response.respondent_phone || '',
                response.department?.name || '',
                response.study_program?.name || '',
                format(new Date(response.submitted_at), 'yyyy-MM-dd HH:mm:ss'),
                ...displayFields.map(f => getFieldValue(response, f.id)),
            ]);

            // Convert to CSV
            const csvContent = [
                headers.join(','),
                ...rows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
            ].join('\n');

            // Download
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = `${form?.title || 'responses'}_${format(new Date(), 'yyyyMMdd')}.csv`;
            link.click();

            toast.success(getText('CSV exported', 'CSV diexport'));
        } catch (error: any) {
            toast.error(getText('Failed to export CSV', 'Gagal export CSV'));
        }
    };

    if (loading) {
        return (
            <div className="w-full bg-transparent py-24 flex items-center justify-center">
                <RefreshCw className="h-8 w-8 animate-spin text-[#8C5830]" />
            </div>
        );
    }

    if (!form) {
        return (
            <div className="w-full bg-transparent py-24 flex items-center justify-center">
                <div className="text-center">
                    <FileText className="h-16 w-16 text-[#DAA06D]/60 mx-auto mb-4" />
                    <h2 className="text-xl font-semibold text-[#2C2C2C] mb-2">
                        {getText('Form Not Found', 'Formulir Tidak Ditemukan')}
                    </h2>
                </div>
            </div>
        );
    }

    const displayFields = fields.filter(f => !['header', 'paragraph'].includes(f.field_type)).slice(0, 5);

    return (
        <div className="w-full bg-transparent">
            <div className="max-w-7xl mx-auto space-y-6">
                {/* Header Card */}
                <div className="bg-gradient-to-r from-[#8C5830] via-[#A66D3F] to-[#C48A54] text-white border border-[#DAA06D]/40 rounded-3xl shadow-lg px-6 py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="flex items-center space-x-4">
                        <button
                            onClick={() => navigate('/forms')}
                            className="p-2.5 text-white/90 hover:text-white bg-white/15 hover:bg-white/25 rounded-xl border border-white/20 transition-colors"
                        >
                            <ArrowLeft className="h-5 w-5" />
                        </button>
                        <div>
                            <h1 className="text-2xl font-bold text-white">{form.title}</h1>
                            <p className="text-[#FAF3EA]/90 text-sm mt-0.5">
                                {totalCount} {getText('responses', 'respons')}
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center space-x-2">
                        <button
                            onClick={exportToCSV}
                            className="flex items-center space-x-2 px-4 py-2 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 shadow-sm font-medium"
                        >
                            <FileDown className="h-5 w-5" />
                            <span>CSV</span>
                        </button>
                        <button
                            onClick={exportToPDF}
                            disabled={exporting}
                            className="flex items-center space-x-2 px-4 py-2 bg-rose-600 text-white rounded-xl hover:bg-rose-700 disabled:opacity-50 shadow-sm font-medium"
                        >
                            {exporting ? <RefreshCw className="h-5 w-5 animate-spin" /> : <Printer className="h-5 w-5" />}
                            <span>PDF</span>
                        </button>
                    </div>
                </div>

                {/* Banner Perbaiki Data */}
                {hasOrphanedData && (
                    <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div className="flex items-start gap-3">
                            <AlertTriangle className="h-5 w-5 text-amber-500 flex-shrink-0 mt-0.5" />
                            <div>
                                <p className="text-sm font-semibold text-amber-800">
                                    Data jawaban terdeteksi rusak akibat pengeditan form sebelumnya
                                </p>
                                <p className="text-xs text-amber-600 mt-0.5">
                                    Data masih ada di database dan berhasil ditampilkan sementara.
                                    Klik <strong>Perbaiki Data</strong> untuk memperbaiki secara permanen.
                                </p>
                            </div>
                        </div>
                        <button
                            onClick={handleRepairOrphanedData}
                            disabled={repairing}
                            className="flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-medium disabled:opacity-60 flex-shrink-0"
                        >
                            {repairing
                                ? <RefreshCw className="h-4 w-4 animate-spin" />
                                : <Wrench className="h-4 w-4" />}
                            {repairing ? 'Memperbaiki...' : 'Perbaiki Data'}
                        </button>
                    </div>
                )}

                {/* Filters */}
                <div className="bg-white rounded-xl p-4 shadow-sm border border-gray-200 mb-6">
                    <div className="flex flex-wrap gap-4">
                        {/* Search */}
                        <div className="flex-1 min-w-[200px]">
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
                                <input
                                    type="text"
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                    placeholder={getText('Search any answer (like Google Sheets)...', 'Cari apa saja di semua kolom jawaban...')}
                                    className="w-full pl-10 pr-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                                />
                            </div>
                        </div>

                        {/* Department Filter */}
                        <div>
                            <select
                                value={departmentFilter}
                                onChange={(e) => setDepartmentFilter(e.target.value)}
                                className="px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                                <option value="all">{getText('All Departments', 'Semua Departemen')}</option>
                                {departments.map((dept) => (
                                    <option key={dept.id} value={dept.id}>{dept.name}</option>
                                ))}
                            </select>
                        </div>

                        {/* Study Program Filter */}
                        <div>
                            <select
                                value={studyProgramFilter}
                                onChange={(e) => setStudyProgramFilter(e.target.value)}
                                className="px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                                <option value="all">{getText('All Study Programs', 'Semua Prodi')}</option>
                                {studyPrograms.map((prodi) => (
                                    <option key={prodi.id} value={prodi.id}>{prodi.name}</option>
                                ))}
                            </select>
                        </div>

                        {/* Date Range */}
                        <div className="flex items-center space-x-2">
                            <input
                                type="date"
                                value={dateFrom}
                                onChange={(e) => setDateFrom(e.target.value)}
                                className="px-3 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                            <span className="text-gray-500">-</span>
                            <input
                                type="date"
                                value={dateTo}
                                onChange={(e) => setDateTo(e.target.value)}
                                className="px-3 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                        </div>

                        {/* Refresh */}
                        <button
                            onClick={loadData}
                            className="p-2.5 border border-gray-300 rounded-lg hover:bg-gray-50"
                        >
                            <RefreshCw className={`h-5 w-5 text-gray-600 ${fetchingResponses ? 'animate-spin text-blue-600' : ''}`} />
                        </button>
                    </div>
                </div>

                {/* Responses Table */}
                <div className={`bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden transition-opacity duration-150 ${fetchingResponses ? 'opacity-60' : 'opacity-100'}`}>
                    {filteredResponses.length === 0 ? (
                        <div className="p-12 text-center">
                            <Users className="h-16 w-16 text-gray-300 mx-auto mb-4" />
                            <h3 className="text-lg font-semibold text-gray-900 mb-2">
                                {responses.length === 0
                                    ? getText('No responses yet', 'Belum ada respons')
                                    : getText('No matching responses', 'Tidak ada respons yang cocok')}
                            </h3>
                            <p className="text-gray-600">
                                {responses.length === 0
                                    ? getText('Share your form to start collecting responses', 'Bagikan formulir Anda untuk mulai mengumpulkan respons')
                                    : getText('Try adjusting your filters', 'Coba sesuaikan filter Anda')}
                            </p>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full">
                                <thead className="bg-gray-50 border-b border-gray-200">
                                    <tr>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase">No</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase">{getText('Submitted', 'Waktu')}</th>
                                        {displayFields.map((field) => (
                                            <th key={field.id} className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase truncate max-w-[150px]">
                                                {field.label}
                                            </th>
                                        ))}
                                        <th className="px-6 py-4 text-right text-xs font-semibold text-gray-600 uppercase">{getText('Actions', 'Aksi')}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-200">
                                    {filteredResponses.map((response, index) => (
                                        <tr key={response.id} className="hover:bg-gray-50">
                                            <td className="px-6 py-4 text-sm text-gray-600">{page * PAGE_SIZE + index + 1}</td>
                                            <td className="px-6 py-4 text-sm text-gray-600 whitespace-nowrap">
                                                {format(new Date(response.submitted_at), 'dd MMM yyyy, HH:mm')}
                                            </td>
                                            {displayFields.map((field) => (
                                                <td key={field.id} className="px-6 py-4 text-sm text-gray-600 max-w-[200px]">
                                                    {field.field_type === 'signature' && getSignatureData(response, field.id) ? (
                                                        <img
                                                            src={getSignatureData(response, field.id) || ''}
                                                            alt="Signature"
                                                            loading="lazy"
                                                            className="h-8 w-auto max-w-[100px] object-contain"
                                                        />
                                                    ) : (
                                                        <span className="truncate">{getFieldValue(response, field.id)}</span>
                                                    )}
                                                </td>
                                            ))}
                                            <td className="px-6 py-4 text-right">
                                                <div className="flex items-center justify-end space-x-2">
                                                    <button
                                                        onClick={() => setSelectedResponse(response)}
                                                        className="p-2 text-gray-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg"
                                                    >
                                                        <Eye className="h-4 w-4" />
                                                    </button>
                                                    <button
                                                        onClick={() => setShowDeleteConfirm(response.id)}
                                                        className="p-2 text-gray-500 hover:text-red-600 hover:bg-red-50 rounded-lg"
                                                    >
                                                        <Trash2 className="h-4 w-4" />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {/* Pagination Controls */}
                    {totalCount > PAGE_SIZE && (
                        <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm">
                            <span className="text-gray-600">
                                {getText(
                                    `Showing ${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, totalCount)} of ${totalCount} responses`,
                                    `Menampilkan ${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, totalCount)} dari ${totalCount} respons`
                                )}
                            </span>
                            <div className="flex items-center space-x-2">
                                <button
                                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                                    disabled={page === 0}
                                    className="cursor-pointer px-3 py-1.5 bg-white border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {getText('Previous', 'Sebelumnya')}
                                </button>
                                <span className="px-3 py-1.5 font-semibold text-gray-800">
                                    {page + 1} / {totalPages}
                                </span>
                                <button
                                    onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                                    disabled={page >= totalPages - 1}
                                    className="cursor-pointer px-3 py-1.5 bg-white border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {getText('Next', 'Berikutnya')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {/* Response Detail Modal */}
                {selectedResponse && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                        <div className="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] overflow-hidden shadow-2xl">
                            <div className="flex items-center justify-between p-4 border-b">
                                <h3 className="text-lg font-semibold text-gray-900">
                                    {getText('Response Details', 'Detail Respons')}
                                </h3>
                                <button
                                    onClick={() => setSelectedResponse(null)}
                                    className="p-2 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg"
                                >
                                    <X className="h-5 w-5" />
                                </button>
                            </div>
                            <div className="p-6 overflow-y-auto max-h-[calc(90vh-120px)]">
                                <div className="space-y-4">
                                    {fields
                                        .filter(f => !['header', 'paragraph'].includes(f.field_type))
                                        .map((field) => {
                                            const valueObj = selectedResponse.values?.find(v => v.field_id === field.id);
                                            return (
                                                <div key={field.id} className="border-b border-gray-100 pb-4">
                                                    <p className="text-sm font-medium text-gray-700 mb-1">{field.label}</p>
                                                    {field.field_type === 'signature' && valueObj?.signature_data ? (
                                                        <img
                                                            src={valueObj.signature_data}
                                                            alt="Signature"
                                                            className="max-w-xs border border-gray-200 rounded"
                                                        />
                                                    ) : (
                                                        <p className="text-gray-900">{getFieldValue(selectedResponse, field.id)}</p>
                                                    )}
                                                </div>
                                            );
                                        })}
                                </div>

                                <div className="mt-6 pt-4 border-t border-gray-200 text-sm text-gray-500">
                                    <p>{getText('Submitted on', 'Dikirim pada')}: {format(new Date(selectedResponse.submitted_at), 'dd MMMM yyyy, HH:mm')}</p>
                                    {selectedResponse.department?.name && (
                                        <p>{getText('Department', 'Departemen')}: {selectedResponse.department.name}</p>
                                    )}
                                    {selectedResponse.study_program?.name && (
                                        <p>{getText('Study Program', 'Program Studi')}: {selectedResponse.study_program.name}</p>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Delete Confirmation Modal */}
                {showDeleteConfirm && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
                        <div className="bg-white rounded-xl p-6 max-w-md w-full mx-4 shadow-2xl">
                            <h3 className="text-lg font-semibold text-gray-900 mb-2">
                                {getText('Delete Response?', 'Hapus Respons?')}
                            </h3>
                            <p className="text-gray-600 mb-6">
                                {getText('This action cannot be undone.', 'Tindakan ini tidak dapat dibatalkan.')}
                            </p>
                            <div className="flex justify-end space-x-3">
                                <button
                                    onClick={() => setShowDeleteConfirm(null)}
                                    className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50"
                                >
                                    {getText('Cancel', 'Batal')}
                                </button>
                                <button
                                    onClick={() => handleDelete(showDeleteConfirm)}
                                    className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
                                >
                                    {getText('Delete', 'Hapus')}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default FormResponses;
