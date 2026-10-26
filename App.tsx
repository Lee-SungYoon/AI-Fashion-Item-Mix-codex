
import React, { useState, useEffect } from 'react';
import { ImageSlot, ImageSlotType, GenerationResult } from './types';
import { analyzeImage, generateFashionMix, generateKlingPromptFromImage, generateMidjourneyPromptFromImage } from './services/openaiService';
import ImageUpload from './components/ImageUpload';

const INITIAL_SLOTS: ImageSlot[] = [
  { id: 'face', label: '얼굴/헤어 레퍼런스', data: null, description: '', isProcessing: false },
  { id: 'pose', label: '포즈 레퍼런스', data: null, description: '', isProcessing: false },
];

const CLOTHING_SLOTS: ImageSlot[] = [
  { id: 'outer', label: '아우터', data: null, description: '', isProcessing: false },
  { id: 'top', label: '상의', data: null, description: '', isProcessing: false },
  { id: 'bottom', label: '하의', data: null, description: '', isProcessing: false },
  { id: 'shoes', label: '신발', data: null, description: '', isProcessing: false },
  { id: 'accessory', label: '악세서리.1', data: null, description: '', isProcessing: false },
  { id: 'accessory2', label: '악세서리.2', data: null, description: '', isProcessing: false },
];

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 1800;

const MERGE_MODES = [
  { value: 'balanced', label: '균형 유지' },
  { value: 'face', label: '얼굴 우선' },
  { value: 'pose', label: '포즈 우선' },
] as const;

const CREATIVE_PRESETS = [
  { value: 'editorial', label: 'Studio Editorial' },
  { value: 'lookbook', label: 'Lookbook' },
  { value: 'campaign', label: 'Luxury Campaign' },
  { value: 'street', label: 'Street Editorial' },
] as const;

const MIDJOURNEY_MODES = [
  { value: 'detailed', label: '상세하게' },
  { value: 'short', label: '짧게' },
  { value: 'lookbook', label: '룩북용' },
  { value: 'campaign', label: '광고용' },
] as const;

type MergeMode = typeof MERGE_MODES[number]['value'];
type CreativePreset = typeof CREATIVE_PRESETS[number]['value'];
type MidjourneyMode = typeof MIDJOURNEY_MODES[number]['value'];
type GenerationHistoryItem = {
  id: string;
  imageUrl: string;
  prompt: string;
  klingPrompt?: string;
  createdAt: string;
};

const SectionTitle = ({ children }: { children: React.ReactNode }) => (
  <h2 className="text-xl font-bold text-white">{children}</h2>
);

export default function App() {
  const [slots, setSlots] = useState<ImageSlot[]>(INITIAL_SLOTS);
  const [clothing, setClothing] = useState<ImageSlot[]>(CLOTHING_SLOTS);
  const [additionalPrompt, setAdditionalPrompt] = useState('');
  const [mergeMode, setMergeMode] = useState<MergeMode>('balanced');
  const [creativePreset, setCreativePreset] = useState<CreativePreset>('editorial');
  const [midjourneyMode, setMidjourneyMode] = useState<MidjourneyMode>('detailed');
  const [expandedAnalysisId, setExpandedAnalysisId] = useState<ImageSlotType | null>(null);
  const [history, setHistory] = useState<GenerationHistoryItem[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationStatus, setGenerationStatus] = useState('Synthesizing Editorial');
  const [isPromptLoading, setIsPromptLoading] = useState(false);
  const [isKlingLoading, setIsKlingLoading] = useState(false);
  const [result, setResult] = useState<GenerationResult | null>(null);
  const [mjPrompt, setMjPrompt] = useState<{ positive: string } | null>(null);
  const [klingPrompt, setKlingPrompt] = useState<{ prompt: string } | null>(null);
  const [copySuccess, setCopySuccess] = useState(false);
  const [klingCopySuccess, setKlingCopySuccess] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [apiStatus, setApiStatus] = useState<'checking' | 'ready' | 'missing-key' | 'offline'>('checking');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (errorMsg) {
      const timer = setTimeout(() => setErrorMsg(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [errorMsg]);

  useEffect(() => {
    const checkApiKey = async () => {
      try {
        const response = await fetch('/api/health');
        const health = await response.json();
        setApiStatus(health.ok ? 'ready' : 'missing-key');
      } catch {
        setApiStatus('offline');
      }
    };
    checkApiKey();
  }, []);

  const parseErrorMessage = (err: any) => {
    let message = err.message || '';
    try {
      const parsed = JSON.parse(message);
      message = parsed.error?.message || message;
    } catch (e) {}
    return message;
  };

  const resizeImageForUpload = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const image = new Image();
      image.onerror = () => reject(new Error('이미지를 처리할 수 없습니다.'));
      image.onload = () => {
        const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(image.width, image.height));
        if (scale === 1 && file.size <= 8 * 1024 * 1024) {
          resolve(dataUrl);
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d');
        if (!context) {
          resolve(dataUrl);
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.92));
      };
      image.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });

  const handleUpload = async (id: ImageSlotType, file: File) => {
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setErrorMsg('PNG, JPG, WEBP 이미지만 업로드할 수 있습니다.');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setErrorMsg('이미지 용량은 20MB 이하만 업로드할 수 있습니다.');
      return;
    }
    try {
      const setter = ['face', 'pose'].includes(id) ? setSlots : setClothing;
      setter(prev => prev.map(s => s.id === id ? { ...s, isProcessing: true } : s));
      const base64 = await resizeImageForUpload(file);
      setter(prev => prev.map(s => s.id === id ? { ...s, data: base64 } : s));
      const description = await analyzeImage(base64, id);
      setter(prev => prev.map(s => s.id === id ? { ...s, description, isProcessing: false } : s));
    } catch (err: any) {
      const message = parseErrorMessage(err);
      if (message.includes('RESOURCE_EXHAUSTED')) {
        setErrorMsg('이미지 분석 사용량이 초과되었습니다. 잠시만 기다려 주세요.');
      } else if (message.includes('Invalid image')) {
        setErrorMsg('이미지 형식이나 용량을 확인해 주세요. PNG, JPG, WEBP만 지원합니다.');
      } else {
        setErrorMsg(`분석 실패: ${message || '이미지를 분석할 수 없습니다.'}`);
      }
      const setter = ['face', 'pose'].includes(id) ? setSlots : setClothing;
      setter(prev => prev.map(s => s.id === id ? { ...s, isProcessing: false } : s));
    }
  };

  const clearAll = () => {
    setSlots(INITIAL_SLOTS);
    setClothing(CLOTHING_SLOTS);
    setAdditionalPrompt('');
    setMergeMode('balanced');
    setCreativePreset('editorial');
    setMidjourneyMode('detailed');
    setExpandedAnalysisId(null);
    setResult(null);
    setMjPrompt(null);
    setKlingPrompt(null);
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    setGenerationStatus('Preparing Session...');
    setMjPrompt(null);
    setKlingPrompt(null);
    setResult(null);
    try {
      const faceSlot = slots.find(s => s.id === 'face');
      const poseSlot = slots.find(s => s.id === 'pose');
      const face = faceSlot?.data || '';
      const pose = poseSlot?.data || '';

      const cImages = clothing.filter(c => c.data).map(c => ({
        data: c.data!,
        description: c.description,
        type: c.label
      }));

      const imageUrl = await generateFashionMix({
        faceImage: face,
        faceDesc: faceSlot?.description,
        poseImage: pose,
        poseDesc: poseSlot?.description,
        clothingImages: cImages,
        additionalPrompt,
        mergeMode,
        creativePreset,
        onStatusUpdate: (status) => setGenerationStatus(status)
      });

      setResult({ imageUrl, aspectRatio: '3:4' });
      setIsPromptLoading(true);
      setIsKlingLoading(true);
      try {
        const [mjResult, klingResult] = await Promise.allSettled([
          generateMidjourneyPromptFromImage(imageUrl, midjourneyMode),
          generateKlingPromptFromImage(imageUrl),
        ]);
        let mjPositive = '';
        let klingText = '';

        if (mjResult.status === 'fulfilled') {
          mjPositive = mjResult.value.positive;
          setMjPrompt(mjResult.value);
        } else {
          const promptMessage = parseErrorMessage(mjResult.reason);
          setErrorMsg(`미드저니 프롬프트 생성 실패: ${promptMessage || '결과 이미지를 분석할 수 없습니다.'}`);
        }

        if (klingResult.status === 'fulfilled') {
          klingText = klingResult.value.prompt;
          setKlingPrompt(klingResult.value);
        } else {
          const promptMessage = parseErrorMessage(klingResult.reason);
          setErrorMsg(`Kling 프롬프트 생성 실패: ${promptMessage || '결과 이미지를 분석할 수 없습니다.'}`);
        }

        setHistory(prev => [
          {
            id: String(Date.now()),
            imageUrl,
            prompt: mjPositive,
            klingPrompt: klingText,
            createdAt: new Date().toLocaleString(),
          },
          ...prev,
        ].slice(0, 5));
      } finally {
        setIsPromptLoading(false);
        setIsKlingLoading(false);
      }
    } catch (err: any) {
      const message = parseErrorMessage(err);
      if (message.includes('RESOURCE_EXHAUSTED')) {
        setErrorMsg('시스템 사용량이 초과되었습니다. 1분 정도 기다린 후 다시 시도해 주세요.');
      } else if (message.includes('SAFETY')) {
        setErrorMsg('안전 정책에 의해 생성이 차단되었습니다. 다른 이미지나 프롬프트를 사용해 주세요.');
      } else {
        setErrorMsg(`생성 실패: ${message || '알 수 없는 오류가 발생했습니다.'}`);
      }
    } finally {
      setIsGenerating(false);
    }
  };

  const handleGeneratePrompt = async () => {
    if (!result?.imageUrl) return;
    setIsPromptLoading(true);
    try {
      const mjp = await generateMidjourneyPromptFromImage(result.imageUrl, midjourneyMode);
      setMjPrompt(mjp);
      setHistory(prev => [
        {
          id: String(Date.now()),
          imageUrl: result.imageUrl,
          prompt: mjp.positive,
          klingPrompt: klingPrompt?.prompt,
          createdAt: new Date().toLocaleString(),
        },
        ...prev,
      ].slice(0, 5));
    } catch (err: any) {
      const message = parseErrorMessage(err);
      if (message.includes('RESOURCE_EXHAUSTED')) {
        setErrorMsg('프롬프트 생성 사용량이 초과되었습니다.');
      } else {
        setErrorMsg(`프롬프트 생성 실패: ${message || '오류 발생'}`);
      }
    } finally {
      setIsPromptLoading(false);
    }
  };

  const handleGenerateKlingPrompt = async () => {
    if (!result?.imageUrl) return;
    setIsKlingLoading(true);
    try {
      const prompt = await generateKlingPromptFromImage(result.imageUrl);
      setKlingPrompt(prompt);
      setHistory(prev => [
        {
          id: String(Date.now()),
          imageUrl: result.imageUrl,
          prompt: mjPrompt?.positive || '',
          klingPrompt: prompt.prompt,
          createdAt: new Date().toLocaleString(),
        },
        ...prev,
      ].slice(0, 5));
    } catch (err: any) {
      const message = parseErrorMessage(err);
      if (message.includes('RESOURCE_EXHAUSTED')) {
        setErrorMsg('Kling 프롬프트 생성 사용량이 초과되었습니다.');
      } else {
        setErrorMsg(`Kling 프롬프트 생성 실패: ${message || '오류 발생'}`);
      }
    } finally {
      setIsKlingLoading(false);
    }
  };

  const handleDownload = () => {
    if (!result?.imageUrl) return;
    const link = document.createElement('a');
    link.href = result.imageUrl;
    link.download = `ai-fashion-mix-editorial-${Date.now()}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const fullMJ = mjPrompt?.positive || "";
  const fullKling = klingPrompt?.prompt || "";
  const faceSlot = slots.find(s => s.id === 'face');
  const poseSlot = slots.find(s => s.id === 'pose');
  const uploadedClothing = clothing.filter(c => c.data);
  const pendingAnalysis = [...slots, ...clothing].some(s => s.isProcessing);
  const checklistItems = [
    { label: '얼굴', ready: Boolean(faceSlot?.data), note: faceSlot?.description ? '분석 완료' : '대기' },
    { label: '포즈', ready: Boolean(poseSlot?.data), note: poseSlot?.description ? '분석 완료' : '대기' },
    { label: '의류', ready: uploadedClothing.length > 0, note: `${uploadedClothing.length}개 업로드` },
    { label: '분석', ready: !pendingAnalysis && [...slots, ...uploadedClothing].filter(s => s.data).every(s => s.description), note: pendingAnalysis ? '진행 중' : '준비됨' },
  ];
  const analyzedSlots = [...slots, ...clothing].filter(s => s.description);

  if (apiStatus !== 'ready' && apiStatus !== 'checking') {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center p-8 text-center">
        <div className="max-w-md space-y-8">
          <div className="space-y-4">
            <h1 className="text-4xl font-black tracking-tighter uppercase">
              {apiStatus === 'offline' ? 'Server Unavailable' : 'API Key Required'}
            </h1>
            <p className="text-zinc-400 text-sm leading-relaxed">
              {apiStatus === 'offline'
                ? '로컬 OpenAI 프록시 서버에 연결할 수 없습니다. npm run dev로 서버를 실행한 뒤 다시 시도해주세요.'
                : <>OpenAI API 서버에 <code className="text-indigo-300">OPENAI_API_KEY</code>가 필요합니다. 서버 환경에 키를 설정한 뒤 다시 시작해주세요.</>}
            </p>
            <div className="bg-indigo-500/10 border border-indigo-500/20 rounded-xl p-4 text-xs text-indigo-300 text-left">
              <p className="font-bold mb-1">Important Note:</p>
              <p>API 키는 브라우저에 노출되지 않으며 서버 프록시에서만 사용됩니다. OpenAI Platform의 API 결제와 권한을 확인해주세요.</p>
            </div>
          </div>
          {apiStatus === 'missing-key' && (
            <p className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-left text-xs leading-relaxed text-zinc-400">
              Add <code className="text-indigo-300">OPENAI_API_KEY</code> to <code className="text-indigo-300">.env.local</code>, then run <code className="text-indigo-300">npm run dev</code> again.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (apiStatus === 'checking') {
    return <div className="min-h-screen bg-black flex items-center justify-center"><div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin"></div></div>;
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-black font-sans text-white selection:bg-indigo-600/30">
      {/* Error Toast */}
      {errorMsg && (
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[100] animate-in slide-in-from-bottom-5 fade-in duration-300">
          <div className="bg-red-600/90 backdrop-blur-md px-6 py-3 rounded-2xl flex items-center gap-3 shadow-2xl border border-red-500/50">
            <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
            <span className="text-[12px] font-bold uppercase tracking-tight">{errorMsg}</span>
            <button onClick={() => setErrorMsg(null)} className="ml-4 text-white/50 hover:text-white"><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg></button>
          </div>
        </div>
      )}

      <header className="relative mx-auto max-w-[1920px] px-6 pb-2 pt-8 text-center">
        <div className="mb-2 flex items-center justify-center gap-3">
          <h1 className="text-4xl font-bold tracking-tight text-white">AI Fashion / Item Mix</h1>
          <span className="rounded-md bg-[#4F46E5] px-2.5 py-1 text-xs font-bold tracking-wider text-white shadow-lg shadow-indigo-500/20">PRO</span>
        </div>
        <p className="text-sm font-medium text-gray-500">OpenAI Image · High 품질</p>

        <button
          id="reset-session-btn"
          onClick={clearAll}
          className="mt-4 text-[10px] font-bold uppercase tracking-wider text-gray-700 transition-colors hover:text-red-500 md:absolute md:right-12 md:top-10 md:mt-0"
        >
          Reset Session
        </button>
      </header>

      <main className="mx-auto max-w-[1920px] p-6 md:p-8 lg:p-12">
        <div className="grid grid-cols-1 items-start gap-12 lg:grid-cols-12">
        {/* Left Panel */}
        <section className="flex flex-col gap-8 lg:col-span-6">
          <div className="space-y-4">
            <SectionTitle>1. 레퍼런스 이미지</SectionTitle>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">{slots.map(s => <ImageUpload key={s.id} {...s} onUpload={handleUpload} onDelete={(id) => setSlots(p => p.map(x => x.id === id ? {...x, data: null, description: ''} : x))} />)}</div>
          </div>

          <div className="space-y-4">
            <SectionTitle>2. 의류 아이템</SectionTitle>
            <div className="rounded-2xl border border-white/5 bg-[#050505] p-2">
              <div className="grid grid-cols-2 gap-4 md:grid-cols-3">{clothing.map(c => <ImageUpload key={c.id} {...c} onUpload={handleUpload} onDelete={(id) => setClothing(p => p.map(x => x.id === id ? {...x, data: null, description: ''} : x))} />)}</div>
            </div>
            {analyzedSlots.length > 0 && (
              <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <p className="text-[13px] font-bold text-gray-300">분석 결과</p>
                  <span className="text-[10px] text-gray-600">{analyzedSlots.length}개 분석됨</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {analyzedSlots.map(item => (
                    <button
                      key={item.id}
                      onClick={() => setExpandedAnalysisId(expandedAnalysisId === item.id ? null : item.id)}
                      className={`rounded-lg border px-3 py-2 text-[11px] font-bold transition-colors ${expandedAnalysisId === item.id ? 'border-indigo-400/50 bg-indigo-500/10 text-indigo-300' : 'border-white/10 bg-black/20 text-gray-400 hover:border-white/20 hover:text-gray-200'}`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                {expandedAnalysisId && (
                  <p className="mt-4 max-h-32 overflow-y-auto whitespace-pre-wrap rounded-xl border border-white/5 bg-black/30 p-4 text-[11px] leading-relaxed text-gray-400">
                    {analyzedSlots.find(item => item.id === expandedAnalysisId)?.description}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <SectionTitle>3. 추가 프롬프트</SectionTitle>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-4">
                <p className="mb-3 text-[12px] font-bold text-gray-300">References 병합 강도</p>
                <div className="grid grid-cols-3 gap-2">
                  {MERGE_MODES.map(mode => (
                    <button
                      key={mode.value}
                      onClick={() => setMergeMode(mode.value)}
                      className={`rounded-lg px-3 py-2 text-[11px] font-bold transition-colors ${mergeMode === mode.value ? 'bg-indigo-500 text-white' : 'bg-white/[0.04] text-gray-500 hover:text-gray-200'}`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-4">
                <p className="mb-3 text-[12px] font-bold text-gray-300">스타일 프리셋</p>
                <select
                  value={creativePreset}
                  onChange={(event) => setCreativePreset(event.target.value as CreativePreset)}
                  className="h-10 w-full rounded-lg border border-white/10 bg-black px-3 text-[12px] font-bold text-gray-300 focus:border-indigo-500/50 focus:outline-none"
                >
                  {CREATIVE_PRESETS.map(preset => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
                </select>
              </div>
            </div>
            <textarea
              value={additionalPrompt}
              onChange={(e) => setAdditionalPrompt(e.target.value)}
              placeholder="배경, 조명, 분위기 또는 특정 디테일을 입력하세요 (예: 80s Cyberpunk, Studio Soft Lighting, Vogue Style...)"
              className="h-32 w-full resize-none rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-[13px] text-gray-300 transition-all placeholder:text-gray-700 focus:border-indigo-500/50 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="rounded-2xl border border-white/5 bg-[#050505] p-4">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[13px] font-bold text-white">생성 전 체크리스트</p>
              <span className="text-[10px] text-gray-600">{checklistItems.filter(item => item.ready).length}/{checklistItems.length}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {checklistItems.map(item => (
                <div key={item.label} className={`rounded-xl border p-3 ${item.ready ? 'border-indigo-500/20 bg-indigo-500/5' : 'border-white/5 bg-black/20'}`}>
                  <p className={`text-[12px] font-bold ${item.ready ? 'text-indigo-300' : 'text-gray-500'}`}>{item.label}</p>
                  <p className="mt-1 text-[10px] text-gray-600">{item.note}</p>
                </div>
              ))}
            </div>
          </div>

          <button
            id="generate-image-btn"
            onClick={handleGenerate}
            className="w-full rounded-xl bg-[#242b35] py-6 text-[16px] font-bold text-gray-200 shadow-2xl transition-all hover:bg-[#303846] active:scale-[0.98] disabled:cursor-not-allowed disabled:text-gray-500 disabled:opacity-50 disabled:active:scale-100"
            disabled={isGenerating || pendingAnalysis}
          >
            {isGenerating ? "이미지 생성 중..." : "2K 이미지 생성"}
          </button>
        </section>

        {/* Right Panel */}
        <section className="space-y-8 lg:col-span-6">
          <div className="flex items-center justify-between">
            <SectionTitle>4. 생성 결과</SectionTitle>
            {result && (
              <button
                id="header-download-btn"
                onClick={handleDownload}
                className="group flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-[12px] font-bold text-gray-300 transition-all hover:border-indigo-500/30 hover:bg-white/[0.06] active:scale-95"
              >
                <svg className="w-4 h-4 text-zinc-400 group-hover:text-indigo-400 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                <span>Download PNG</span>
              </button>
            )}
          </div>

          <div className="group relative aspect-[3/4] overflow-hidden rounded-2xl border-2 border-dashed border-white/10 bg-white/[0.02]">
            {isGenerating ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-6 bg-black/40 backdrop-blur-sm z-30">
                <div className="w-12 h-12 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
                <div className="flex flex-col items-center gap-2">
                  <p className="animate-pulse text-[13px] font-bold text-indigo-400">{generationStatus}</p>
                  <p className="text-[10px] text-gray-500">{generationStatus.includes('Intent') ? 'Creative directive 정리 중...' : 'Fashion layers 적용 중...'}</p>
                </div>
              </div>
            ) : result ? (
              <>
                <img src={result.imageUrl} className="w-full h-full object-contain" alt="Generated Fashion Output" />
                {/* Hover Overlay Buttons */}
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-start justify-end p-6 gap-3 z-20">
                  <button
                    onClick={() => setIsModalOpen(true)}
                    className="p-3 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/20 rounded-xl transition-all active:scale-95 group/btn"
                    title="Enlarge View"
                  >
                    <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0zM10 7v3m0 0v3m0-3h3m-3 0H7" />
                    </svg>
                  </button>
                  <button
                    onClick={handleDownload}
                    className="p-3 bg-indigo-500 hover:bg-indigo-600 backdrop-blur-md border border-indigo-400/50 rounded-xl transition-all active:scale-95"
                    title="Download Image"
                  >
                    <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                  </button>
                </div>
              </>
            ) : (
              <div className="flex h-full items-center justify-center text-[13px] font-medium text-gray-700">생성 결과가 여기에 표시됩니다</div>
            )}
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-bold text-white">5. AI Generated Midjourney</h3>
              {result && !isPromptLoading && !mjPrompt && (
                <button
                  id="generate-prompt-btn"
                  onClick={handleGeneratePrompt}
                  className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2 text-[11px] font-bold text-gray-300 transition-colors hover:border-indigo-500/30 hover:bg-white/[0.06]"
                >
                  프롬프트 생성하기
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {MIDJOURNEY_MODES.map(mode => (
                <button
                  key={mode.value}
                  onClick={() => setMidjourneyMode(mode.value)}
                  className={`rounded-lg border px-3 py-2 text-[11px] font-bold transition-colors ${midjourneyMode === mode.value ? 'border-indigo-400/50 bg-indigo-500/10 text-indigo-300' : 'border-white/10 bg-white/[0.03] text-gray-500 hover:text-gray-200'}`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
            <div className="relative rounded-xl border border-indigo-500/10 bg-[#020617] p-6">
              <div className="flex justify-end mb-4 h-9">
                {mjPrompt && (
                  <button
                    onClick={() => { navigator.clipboard.writeText(fullMJ); setCopySuccess(true); setTimeout(() => setCopySuccess(false), 2000); }}
                    className="h-full w-[110px] rounded-lg bg-white text-[12px] font-bold text-black transition-all hover:bg-gray-200 active:scale-95"
                  >
                    {copySuccess ? "Copied!" : "Copy Prompt"}
                  </button>
                )}
              </div>
              <pre className="min-h-[60px] whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-gray-300">
                {isPromptLoading ? "4번 생성 결과 이미지를 분석해 미드저니용 프롬프트를 만드는 중..." : fullMJ || (result ? "결과 이미지 기준 프롬프트를 생성할 수 있습니다." : "Awaiting results...")}
              </pre>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-bold text-white">6. Kling Prompt</h3>
              {result && !isKlingLoading && !klingPrompt && (
                <button
                  id="generate-kling-prompt-btn"
                  onClick={handleGenerateKlingPrompt}
                  className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2 text-[11px] font-bold text-gray-300 transition-colors hover:border-indigo-500/30 hover:bg-white/[0.06]"
                >
                  프롬프트 생성하기
                </button>
              )}
            </div>
            <div className="relative rounded-xl border border-indigo-500/10 bg-[#020617] p-6">
              <div className="flex justify-end mb-4 h-9">
                {klingPrompt && (
                  <button
                    onClick={() => { navigator.clipboard.writeText(fullKling); setKlingCopySuccess(true); setTimeout(() => setKlingCopySuccess(false), 2000); }}
                    className="h-full w-[110px] rounded-lg bg-white text-[12px] font-bold text-black transition-all hover:bg-gray-200 active:scale-95"
                  >
                    {klingCopySuccess ? "Copied!" : "Copy Prompt"}
                  </button>
                )}
              </div>
              <pre className="min-h-[80px] whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-gray-300">
                {isKlingLoading ? "4번 생성 결과 이미지를 분석해 Kling Omni용 모션 프롬프트를 만드는 중..." : fullKling || (result ? "결과 이미지 기준 Kling Omni용 프롬프트를 생성할 수 있습니다." : "Awaiting results...")}
              </pre>
            </div>
          </div>

          {history.length > 0 && (
            <div className="space-y-4">
              <h3 className="text-xl font-bold text-white">최근 생성 히스토리</h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {history.map(item => (
                  <button
                    key={item.id}
                    onClick={() => {
                      setResult({ imageUrl: item.imageUrl, aspectRatio: '3:4' });
                      setMjPrompt(item.prompt ? { positive: item.prompt } : null);
                      setKlingPrompt(item.klingPrompt ? { prompt: item.klingPrompt } : null);
                    }}
                    className="flex gap-3 rounded-xl border border-white/5 bg-white/[0.02] p-3 text-left transition-colors hover:border-indigo-500/30"
                  >
                    <img src={item.imageUrl} alt="" className="h-20 w-14 rounded-lg object-cover" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-bold text-gray-400">{item.createdAt}</p>
                      <p className="mt-2 line-clamp-3 text-[10px] leading-relaxed text-gray-600">{item.prompt || item.klingPrompt}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
        </div>
      </main>

      {/* Fullscreen Enlarge Modal */}
      {isModalOpen && result && (
        <div
          className="fixed inset-0 z-50 bg-black/95 backdrop-blur-2xl flex items-center justify-center p-4 md:p-10 animate-in fade-in zoom-in duration-300"
          onClick={() => setIsModalOpen(false)}
        >
          <div className="relative max-w-full max-h-full flex flex-col items-center">
            <button
              className="absolute -top-12 right-0 md:-right-12 text-white/50 hover:text-white transition-colors"
              onClick={() => setIsModalOpen(false)}
            >
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            <img
              src={result.imageUrl}
              className="max-w-full max-h-[90vh] object-contain rounded-lg shadow-2xl"
              alt="Enlarged Fashion View"
              onClick={(e) => e.stopPropagation()}
            />
            <div className="mt-6 flex gap-4">
              <button
                onClick={(e) => { e.stopPropagation(); handleDownload(); }}
                className="bg-indigo-600 hover:bg-indigo-500 px-6 py-3 rounded-xl font-bold text-[14px] flex items-center gap-2 transition-all"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Download HD PNG
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
