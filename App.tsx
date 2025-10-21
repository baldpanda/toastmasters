
import React, { useState, useRef, useCallback } from 'react';
// Fix: Removed unused and non-exported type 'LiveSession'.
import { GoogleGenAI, LiveServerMessage, Modality } from "@google/genai";
import { generateTableTopic } from './services/geminiService';
import { decode, decodeAudioData, createPcmBlob } from './utils/audio';

type AppStatus = 'idle' | 'generating_topic' | 'topic_ready' | 'recording' | 'processing_review' | 'review_ready' | 'error';

const SpinnerIcon = () => (
    <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
    </svg>
);

const MicrophoneIcon = () => (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.49 6-3.31 6-6.72h-1.7z"></path>
    </svg>
);

const StopIcon = () => (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" viewBox="0 0 24 24" fill="currentColor">
        <path d="M6 6h12v12H6z"></path>
    </svg>
);


export default function App() {
    const [status, setStatus] = useState<AppStatus>('idle');
    const [topic, setTopic] = useState<string>('');
    const [userTranscript, setUserTranscript] = useState<string>('');
    const [feedbackTranscript, setFeedbackTranscript] = useState<string>('');
    const [error, setError] = useState<string>('');

    // Fix: Replaced non-exported 'LiveSession' with 'any'.
    const sessionPromiseRef = useRef<Promise<any> | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const outputAudioContextRef = useRef<AudioContext | null>(null);
    const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
    const mediaStreamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const nextAudioStartTimeRef = useRef<number>(0);
    const audioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

    const handleGenerateTopic = async () => {
        setStatus('generating_topic');
        const newTopic = await generateTableTopic();
        setTopic(newTopic);
        setStatus('topic_ready');
    };

    const cleanupAudio = useCallback(() => {
        if (scriptProcessorRef.current && audioContextRef.current) {
            scriptProcessorRef.current.disconnect();
            scriptProcessorRef.current = null;
        }
        if (mediaStreamSourceRef.current) {
            mediaStreamSourceRef.current.disconnect();
            mediaStreamSourceRef.current = null;
        }
        
        audioSourcesRef.current.forEach(source => source.stop());
        audioSourcesRef.current.clear();

        nextAudioStartTimeRef.current = 0;

    }, []);

    const handleStartSpeech = async () => {
        if (!process.env.API_KEY) {
            setError("API_KEY environment variable not set.");
            setStatus('error');
            return;
        }

        setStatus('recording');
        setUserTranscript('');
        setFeedbackTranscript('');

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
            outputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });

            const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

            let currentInput = "";
            let currentOutput = "";

            sessionPromiseRef.current = ai.live.connect({
                model: 'gemini-2.5-flash-native-audio-preview-09-2025',
                config: {
                    responseModalities: [Modality.AUDIO],
                    inputAudioTranscription: {},
                    outputAudioTranscription: {},
                    systemInstruction: `You are an expert Toastmasters evaluator providing feedback on a Table Topics speech. The topic is: "${topic}". After the user finishes speaking, provide a comprehensive evaluation covering their speech structure (opening, body, conclusion), clarity, vocal variety, pacing, and use of filler words. Wait for the user to finish speaking before you start your evaluation. Keep your feedback concise and under 1 minute.`,
                },
                callbacks: {
                    onopen: () => {
                        const source = audioContextRef.current!.createMediaStreamSource(stream);
                        mediaStreamSourceRef.current = source;
                        const scriptProcessor = audioContextRef.current!.createScriptProcessor(4096, 1, 1);
                        scriptProcessorRef.current = scriptProcessor;

                        scriptProcessor.onaudioprocess = (audioProcessingEvent) => {
                            const inputData = audioProcessingEvent.inputBuffer.getChannelData(0);
                            const pcmBlob = createPcmBlob(inputData);
                            // Fix: Adhered to Gemini API guidelines by removing the conditional check around sending real-time input.
                            // The session promise is guaranteed to be available in this callback.
                            sessionPromiseRef.current!.then((session) => {
                                session.sendRealtimeInput({ media: pcmBlob });
                            });
                        };
                        source.connect(scriptProcessor);
                        scriptProcessor.connect(audioContextRef.current!.destination);
                    },
                    onmessage: async (message: LiveServerMessage) => {
                        if (message.serverContent?.inputTranscription) {
                            currentInput += message.serverContent.inputTranscription.text;
                            setUserTranscript(currentInput);
                        }
                        if (message.serverContent?.outputTranscription) {
                            currentOutput += message.serverContent.outputTranscription.text;
                            setFeedbackTranscript(currentOutput);
                        }

                        const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
                        if (audioData && outputAudioContextRef.current) {
                            const audioBuffer = await decodeAudioData(
                                decode(audioData),
                                outputAudioContextRef.current,
                                24000,
                                1
                            );
                            const source = outputAudioContextRef.current.createBufferSource();
                            source.buffer = audioBuffer;
                            source.connect(outputAudioContextRef.current.destination);
                            
                            const currentTime = outputAudioContextRef.current.currentTime;
                            nextAudioStartTimeRef.current = Math.max(nextAudioStartTimeRef.current, currentTime);

                            source.start(nextAudioStartTimeRef.current);
                            nextAudioStartTimeRef.current += audioBuffer.duration;
                            audioSourcesRef.current.add(source);
                            source.onended = () => {
                                audioSourcesRef.current.delete(source);
                                if (audioSourcesRef.current.size === 0) {
                                    setStatus('review_ready');
                                }
                            };
                        }

                        if(message.serverContent?.turnComplete) {
                            // The turn is complete, but audio might still be playing.
                            // The status change is handled by the audio source onended event.
                        }
                    },
                    onclose: () => {
                        cleanupAudio();
                        if (stream) {
                            stream.getTracks().forEach(track => track.stop());
                        }
                    },
                    onerror: (e) => {
                        console.error('Gemini Live API Error:', e);
                        setError('An error occurred with the AI connection.');
                        setStatus('error');
                        cleanupAudio();
                         if (stream) {
                            stream.getTracks().forEach(track => track.stop());
                        }
                    }
                }
            });

        } catch (err) {
            console.error('Error starting speech:', err);
            setError('Could not access microphone. Please check your permissions.');
            setStatus('error');
        }
    };

    const handleStopSpeech = async () => {
        setStatus('processing_review');
        if (sessionPromiseRef.current) {
            const session = await sessionPromiseRef.current;
            session.close();
            // Fix: Adhered to Gemini API guidelines by not nullifying the session promise ref,
            // which simplifies logic in the `onaudioprocess` callback.
        }
        cleanupAudio();
    };

    const handleReset = () => {
        setStatus('idle');
        setTopic('');
        setUserTranscript('');
        setFeedbackTranscript('');
        setError('');
        cleanupAudio();
    };

    return (
        <div className="min-h-screen bg-gray-900 text-gray-100 flex flex-col items-center p-4 sm:p-6 font-sans">
            <div className="w-full max-w-3xl mx-auto">
                <header className="text-center mb-8">
                    <h1 className="text-4xl sm:text-5xl font-bold text-cyan-400">Toastmaster</h1>
                    <h2 className="text-2xl sm:text-3xl font-light text-gray-300">Table Topics Coach</h2>
                </header>

                <main className="space-y-8">
                    {status === 'error' && (
                        <div className="bg-red-800/50 border border-red-600 text-red-200 px-4 py-3 rounded-lg relative" role="alert">
                            <strong className="font-bold">Error: </strong>
                            <span className="block sm:inline">{error}</span>
                        </div>
                    )}

                    {/* Step 1: Generate Topic */}
                    <div className="bg-gray-800 rounded-xl shadow-lg p-6">
                        <h3 className="text-lg font-semibold text-gray-400 mb-4 flex items-center">
                            <span className="flex items-center justify-center w-8 h-8 rounded-full bg-cyan-500 text-gray-900 font-bold mr-3">1</span>
                            Generate a Topic
                        </h3>
                        {status === 'idle' && (
                             <button onClick={handleGenerateTopic} className="w-full bg-cyan-600 hover:bg-cyan-500 text-white font-bold py-3 px-4 rounded-lg transition duration-300 ease-in-out transform hover:scale-105">
                                Get New Topic
                            </button>
                        )}
                         {status === 'generating_topic' && (
                            <div className="w-full bg-gray-700 text-gray-400 font-bold py-3 px-4 rounded-lg flex items-center justify-center">
                                <SpinnerIcon />
                                <span className="ml-2">Generating...</span>
                            </div>
                        )}
                        {topic && (status === 'topic_ready' || status === 'recording' || status === 'processing_review' || status === 'review_ready') && (
                            <div className="mt-4 p-4 bg-gray-900/50 rounded-lg">
                                <p className="text-cyan-300 text-center text-lg italic">"{topic}"</p>
                            </div>
                        )}
                    </div>

                     {/* Step 2: Record Speech */}
                    {(status === 'topic_ready' || status === 'recording' || status === 'processing_review') && (
                         <div className="bg-gray-800 rounded-xl shadow-lg p-6">
                            <h3 className="text-lg font-semibold text-gray-400 mb-4 flex items-center">
                                <span className="flex items-center justify-center w-8 h-8 rounded-full bg-cyan-500 text-gray-900 font-bold mr-3">2</span>
                                Deliver Your Speech
                            </h3>
                             {status === 'topic_ready' && (
                                <button onClick={handleStartSpeech} className="w-full flex justify-center items-center gap-2 bg-green-600 hover:bg-green-500 text-white font-bold py-3 px-4 rounded-lg transition duration-300 ease-in-out transform hover:scale-105">
                                    <MicrophoneIcon/> Start Speech
                                </button>
                            )}
                            {status === 'recording' && (
                                <button onClick={handleStopSpeech} className="w-full flex justify-center items-center gap-2 bg-red-600 hover:bg-red-500 text-white font-bold py-3 px-4 rounded-lg transition duration-300 ease-in-out">
                                    <StopIcon/> Stop Speech & Get Review
                                </button>
                            )}
                             {status === 'processing_review' && (
                                <div className="w-full bg-gray-700 text-gray-400 font-bold py-3 px-4 rounded-lg flex items-center justify-center">
                                    <SpinnerIcon />
                                    <span className="ml-2">Evaluating your speech...</span>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Step 3: Review */}
                    {(userTranscript || feedbackTranscript) && (status === 'recording' || status === 'processing_review' || status === 'review_ready') && (
                        <div className="bg-gray-800 rounded-xl shadow-lg p-6">
                            <h3 className="text-lg font-semibold text-gray-400 mb-4 flex items-center">
                                <span className="flex items-center justify-center w-8 h-8 rounded-full bg-cyan-500 text-gray-900 font-bold mr-3">3</span>
                                AI Evaluation
                            </h3>
                            <div className="space-y-6">
                                <div>
                                    <h4 className="font-semibold text-cyan-400 mb-2">Your Speech (Transcript)</h4>
                                    <p className="p-4 bg-gray-900/50 rounded-lg min-h-[60px] text-gray-300 italic">{userTranscript || "..."}</p>
                                </div>
                                <div>
                                    <h4 className="font-semibold text-cyan-400 mb-2">AI Feedback (Transcript)</h4>
                                    <p className="p-4 bg-gray-900/50 rounded-lg min-h-[60px] text-gray-300">{feedbackTranscript || "..."}</p>
                                </div>
                            </div>
                        </div>
                    )}
                    
                    {/* Reset Button */}
                    {/* Fix: Removed redundant 'status !== "idle"' check which was causing a TypeScript error. */}
                    { (status === 'review_ready' || status === 'error' || status === 'topic_ready') && (
                         <div className="text-center pt-4">
                            <button onClick={handleReset} className="bg-gray-600 hover:bg-gray-500 text-white font-bold py-3 px-6 rounded-lg transition duration-300 ease-in-out">
                                Start Over
                            </button>
                        </div>
                    )}
                </main>
            </div>
        </div>
    );
}
