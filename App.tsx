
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

const MAX_IMAGE_DIMENSION = 1800;

function resizeImageForUpload(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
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
}

export default function App() {
  const [slots, setSlots] = useState<ImageSlot[]>(INITIAL_SLOTS);
  const [clothing, setClothing] = useState<ImageSlot[]>(CLOTHING_SLOTS);
  const [additionalPrompt, setAdditionalPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationStatus, setGenerationStatus] = useState('Synthesizing Editorial');
  const [isPromptLoading, setIsPromptLoading] = useState(false);
  const [result, setResult] = useState<GenerationResult | null>(null);
  const [mjPrompt, setMjPrompt] = useState<{ positive: string } | null>(null);
  const [klingPrompt, setKlingPrompt] = useState<{ prompt: string } | null>(null);
  const [isKlingLoading, setIsKlingLoading] = useState(false);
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

  const handleUpload = async (id: ImageSlotType, file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setErrorMsg('PNG, JPEG 또는 WebP 이미지만 업로드할 수 있습니다.');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setErrorMsg('이미지 파일은 20MB 이하로 업로드해 주세요.');
      return;
    }
    try {
      const base64 = await resizeImageForUpload(file);
      const setter = ['face', 'pose'].includes(id) ? setSlots : setClothing;
      setter(prev => prev.map(s => s.id === id ? { ...s, data: base64, description: '', isProcessing: true } : s));
      const description = await analyzeImage(base64, id);
      setter(prev => prev.map(s => s.id === id ? { ...s, description, isProcessing: false } : s));
    } catch (err: any) {
        const message = parseErrorMessage(err);
        if (message.includes('RESOURCE_EXHAUSTED')) {
          setErrorMsg('이미지 분석 사용량이 초과되었습니다. 잠시만 기다려 주세요.');
        } else {
          setErrorMsg(`분석 실패: ${message || '이미지를 분석할 수 없습니다.'}`);
        }
      const setter = ['face', 'pose'].includes(id) ? setSlots : setClothing;
      setter(prev => prev.map(s => s.id === id ? { ...s, isProcessing: false, description: '' } : s));
    }
  };

  const clearAll = () => {
    setSlots(INITIAL_SLOTS);
    setClothing(CLOTHING_SLOTS);
    setAdditionalPrompt('');
    setResult(null);
    setMjPrompt(null);
    setKlingPrompt(null);
  };

  const handleGenerate = async () => {
    const faceSlot = slots.find(s => s.id === 'face');
    const poseSlot = slots.find(s => s.id === 'pose');
    const uploadedClothing = clothing.filter(c => c.data);
    if (!faceSlot?.data || !poseSlot?.data || uploadedClothing.length === 0) {
      setErrorMsg('얼굴/헤어, 포즈, 의류 아이템을 각각 1개 이상 업로드해 주세요.');
      return;
    }
    if ([...slots, ...uploadedClothing].some(s => s.isProcessing || !s.description)) {
      setErrorMsg('업로드 이미지 분석이 모두 완료된 후 생성해 주세요.');
      return;
    }
    setIsGenerating(true);
    setGenerationStatus('Preparing Session...');
    setMjPrompt(null);
    setKlingPrompt(null);
    setResult(null);
    try {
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
        onStatusUpdate: (status) => setGenerationStatus(status)
      });
      
      setResult({ imageUrl, aspectRatio: '3:4' });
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
      const mjp = await generateMidjourneyPromptFromImage(result.imageUrl);
      setMjPrompt(mjp);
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
      setKlingPrompt(await generateKlingPromptFromImage(result.imageUrl));
    } catch (err: any) {
      const message = parseErrorMessage(err);
      setErrorMsg(`Kling 프롬프트 생성 실패: ${message || '오류 발생'}`);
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

  const fullMJ = mjPrompt?.positive || '';
  const fullKling = klingPrompt?.prompt || '';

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
    <div className="min-h-screen bg-black text-white">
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

      <header className="p-8 border-b border-zinc-900 text-center relative">
        <div className="flex items-center justify-center gap-4">
          <h1 className="text-[36px] font-bold tracking-tight">AI Fashion / Item Mix</h1>
          <div className="bg-[#5456f3] px-3 py-1 rounded-lg flex items-center justify-center">
            <span className="text-white text-[12px] font-black uppercase tracking-normal">PRO</span>
          </div>
        </div>
        <p className="text-zinc-600 text-[11px] uppercase tracking-widest mt-2">Studio Editorial Synthesis Engine</p>
        
        <button 
          id="reset-session-btn"
          onClick={clearAll}
          className="absolute right-8 top-1/2 -translate-y-1/2 text-[10px] font-black uppercase tracking-widest text-zinc-700 hover:text-red-500 transition-colors"
        >
          Reset Session
        </button>
        <a
          href="/design-system.md"
          download="ai-fashion-item-mix-design-system.md"
          className="absolute left-8 top-1/2 -translate-y-1/2 text-[10px] font-black uppercase tracking-widest text-zinc-700 hover:text-indigo-400 transition-colors"
        >
          Download Design System
        </a>
      </header>

      <main className="max-w-[1800px] mx-auto grid grid-cols-1 lg:grid-cols-2 gap-0">
        {/* Left Panel */}
        <section className="p-10 border-r border-zinc-900 space-y-12">
          <div className="space-y-6">
            <h2 className="text-[14px] font-black uppercase">References</h2>
            <div className="grid grid-cols-2 gap-6">{slots.map(s => <ImageUpload key={s.id} {...s} onUpload={handleUpload} onDelete={(id) => setSlots(p => p.map(x => x.id === id ? {...x, data: null, description: '', isProcessing: false} : x))} />)}</div>
          </div>
          
          <div className="space-y-6">
            <h2 className="text-[14px] font-black uppercase">Clothing Items</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">{clothing.map(c => <ImageUpload key={c.id} {...c} onUpload={handleUpload} onDelete={(id) => setClothing(p => p.map(x => x.id === id ? {...x, data: null, description: '', isProcessing: false} : x))} />)}</div>
          </div>

          <div className="space-y-6">
            <h2 className="text-[14px] font-black uppercase tracking-tight">Prompt 추가</h2>
            <textarea
              value={additionalPrompt}
              onChange={(e) => setAdditionalPrompt(e.target.value)}
              placeholder="배경, 조명, 분위기 또는 특정 디테일을 입력하세요 (예: 80s Cyberpunk, Studio Soft Lighting, Vogue Style...)"
              className="w-full h-32 bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-[13px] text-zinc-300 placeholder:text-zinc-700 focus:outline-none focus:border-indigo-500/50 transition-all resize-none"
            />
          </div>

          <button 
            id="generate-image-btn"
            onClick={handleGenerate} 
            className="w-full py-6 bg-[#19ad55] rounded-2xl font-black text-[16px] hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50 disabled:active:scale-100" 
            disabled={isGenerating}
          >
            {isGenerating ? "ANALYZING INTENT..." : "Generate Image(2K)"}
          </button>
        </section>

        {/* Right Panel */}
        <section className="p-10 space-y-10">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-black uppercase">Studio Output</h2>
            {result && (
              <button 
                id="header-download-btn"
                onClick={handleDownload}
                className="flex items-center gap-2 px-4 py-2 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-xl text-[12px] font-bold transition-all active:scale-95 group"
              >
                <svg className="w-4 h-4 text-zinc-400 group-hover:text-indigo-400 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                <span>Download PNG</span>
              </button>
            )}
          </div>
          
          <div className="aspect-[3/4] bg-zinc-950 rounded-3xl border border-zinc-900 overflow-hidden relative group">
            {isGenerating ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-6 bg-black/40 backdrop-blur-sm z-30">
                <div className="w-12 h-12 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
                <div className="flex flex-col items-center gap-2">
                  <p className="text-[14px] font-black uppercase tracking-[0.2em] animate-pulse text-indigo-400">{generationStatus}</p>
                  <p className="text-[10px] text-zinc-500 uppercase tracking-widest">{generationStatus.includes('Intent') ? 'Refining creative directive...' : 'Applying neural fashion layers...'}</p>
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
              <div className="h-full flex items-center justify-center opacity-10 font-bold uppercase tracking-[0.3em] text-[10px]">Awaiting Signal</div>
            )}
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-black">5. AI Generated Midjourney</h3>
              {result && !isPromptLoading && !mjPrompt && (
                <button 
                  id="generate-prompt-btn"
                  onClick={handleGeneratePrompt}
                  className="bg-zinc-800 hover:bg-zinc-700 text-[11px] font-bold py-2 px-4 rounded-lg border border-zinc-700 transition-colors"
                >
                  프롬프트 생성하기
                </button>
              )}
            </div>
            <div className="bg-[#020617] border border-zinc-900 rounded-xl p-6 relative">
              <div className="flex justify-end mb-4 h-9">
                {mjPrompt && (
                  <button 
                    onClick={() => { navigator.clipboard.writeText(fullMJ); setCopySuccess(true); setTimeout(() => setCopySuccess(false), 2000); }}
                    className="w-[110px] h-full bg-[#19ad55] rounded-lg text-[12px] font-bold transition-all active:scale-95"
                  >
                    {copySuccess ? "Copied!" : "Copy Prompt"}
                  </button>
                )}
              </div>
              <pre className="text-[12px] text-zinc-300 font-mono whitespace-pre-wrap leading-relaxed min-h-[60px]">
                {isPromptLoading ? "Analyzing visual data..." : fullMJ || (result ? "Click generate button to create prompt." : "Awaiting results...")}
              </pre>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-black">6. Kling Prompt</h3>
              {result && !isKlingLoading && !klingPrompt && (
                <button
                  id="generate-kling-prompt-btn"
                  type="button"
                  onClick={handleGenerateKlingPrompt}
                  className="bg-zinc-800 hover:bg-zinc-700 text-[11px] font-bold py-2 px-4 rounded-lg border border-zinc-700 transition-colors"
                >
                  Kling Omni 프롬프트 생성
                </button>
              )}
            </div>
            <div className="bg-[#020617] border border-zinc-900 rounded-xl p-6 relative">
              <div className="flex justify-end mb-4 h-9">
                {klingPrompt && (
                  <button
                    type="button"
                    onClick={() => { navigator.clipboard.writeText(fullKling); setKlingCopySuccess(true); setTimeout(() => setKlingCopySuccess(false), 2000); }}
                    className="w-[110px] h-full bg-[#19ad55] rounded-lg text-[12px] font-bold transition-all active:scale-95"
                  >
                    {klingCopySuccess ? 'Copied!' : 'Copy Prompt'}
                  </button>
                )}
              </div>
              <pre className="text-[12px] text-zinc-300 font-mono whitespace-pre-wrap leading-relaxed min-h-[60px]">
                {isKlingLoading ? '4번 생성 결과 이미지를 분석해 Kling Omni용 프롬프트를 만드는 중...' : fullKling || (result ? '결과 이미지 기준 Kling Omni용 프롬프트를 생성할 수 있습니다.' : 'Awaiting results...')}
              </pre>
            </div>
          </div>
        </section>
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
