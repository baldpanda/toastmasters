
import React, { useState, useRef, useCallback, useEffect } from 'react';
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

    const sessionPromiseRef = useRef<Promise<any> | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const outputAudioContextRef = useRef<AudioContext | null>(null);
    const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
    const mediaStreamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const nextAudioStartTimeRef = useRef<number>(0);
    const audioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
    const turnCompleteRef = useRef<boolean>(false);
    const statusRef = useRef<AppStatus>(status);

    useEffect(() => {
        statusRef.current = status;
    }, [status]);

    const setAppStatus = (newStatus: AppStatus) => {
        console.log(`App status changing from '${statusRef.current}' to '${newStatus}'`);
        setStatus(newStatus);
    };


    const handleGenerateTopic = async () => {
        setAppStatus('generating_topic');
        const newTopic = await generateTableTopic();
        setTopic(newTopic);
        setAppStatus('topic_ready');
    };

    const cleanupAudio = useCallback(async (closeSession = true) => {
        console.log("Running cleanup...");
        if (scriptProcessorRef.current) {
            scriptProcessorRef.current.disconnect();
            scriptProcessorRef.current = null;
             console.log("Script processor disconnected.");
        }
        if (mediaStreamSourceRef.current) {
            mediaStreamSourceRef.current.disconnect();
            mediaStreamSourceRef.current = null;
            console.log("Media stream source disconnected.");
        }
        if (mediaStreamRef.current) {
            mediaStreamRef.current.getTracks().forEach(track => track.stop());
            mediaStreamRef.current = null;
            console.log("Media stream stopped.");
        }
        
        audioSourcesRef.current.forEach(source => source.stop());
        audioSourcesRef.current.clear();
        console.log("Cleared pending audio sources.");

        nextAudioStartTimeRef.current = 0;

        if (closeSession && sessionPromiseRef.current) {
            console.log("Closing Gemini Live session.");
            try {
                const session = await sessionPromiseRef.current;
                session.close();
                console.log("Session closed successfully.");
            } catch(e) {
                console.error("Error closing session:", e);
            } finally {
                sessionPromiseRef.current = null;
            }
        }

    }, []);

    const handleStartSpeech = async () => {
        if (!process.env.API_KEY) {
            setError("API_KEY environment variable not set.");
            setAppStatus('error');
            return;
        }

        await cleanupAudio(true); // Full cleanup before starting
        setAppStatus('recording');
        setUserTranscript('');
        setFeedbackTranscript('');
        turnCompleteRef.current = false;

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            mediaStreamRef.current = stream;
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
                        console.log("Gemini Live session opened.");
                        if (!audioContextRef.current || !mediaStreamRef.current) return;
                        const source = audioContextRef.current.createMediaStreamSource(mediaStreamRef.current);
                        mediaStreamSourceRef.current = source;
                        const scriptProcessor = audioContextRef.current.createScriptProcessor(4096, 1, 1);
                        scriptProcessorRef.current = scriptProcessor;

                        scriptProcessor.onaudioprocess = (audioProcessingEvent) => {
                            const inputData = audioProcessingEvent.inputBuffer.getChannelData(0);
                            const pcmBlob = createPcmBlob(inputData);
                            sessionPromiseRef.current?.then((session) => {
                                session.sendRealtimeInput({ media: pcmBlob });
                            });
                        };
                        source.connect(scriptProcessor);
                        scriptProcessor.connect(audioContextRef.current.destination);
                    },
                    onmessage: async (message: LiveServerMessage) => {
                        if (message.serverContent?.inputTranscription) {
                            const text = message.serverContent.inputTranscription.text;
                             console.log(`Received input transcript part: "${text}"`);
                            currentInput += text;
                            setUserTranscript(currentInput);
                        }
                        if (message.serverContent?.outputTranscription) {
                            const text = message.serverContent.outputTranscription.text;
                            console.log(`Received output transcript part: "${text}"`);
                            currentOutput += text;
                            setFeedbackTranscript(currentOutput);
                        }

                        const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
                        if (audioData && outputAudioContextRef.current) {
                            console.log("Received output audio chunk.");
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
                                if (turnCompleteRef.current && audioSourcesRef.current.size === 0) {
                                    console.log("All audio played and turn is complete.");
                                    setAppStatus('review_ready');
                                }
                            };
                        }

                        if(message.serverContent?.turnComplete) {
                            console.log("Received turn complete signal from server.");
                            turnCompleteRef.current = true;
                            if (audioSourcesRef.current.size === 0) {
                                console.log("Turn is complete and no audio is playing.");
                                setAppStatus('review_ready');
                            }
                        }
                    },
                    onclose: () => {
                       console.log("Gemini Live session closed by server.");
                    },
                    onerror: (e) => {
                        console.error('Gemini Live API Error:', e);
                        setError('An error occurred with the AI connection.');
                        setAppStatus('error');
                        cleanupAudio(true);
                    }
                }
            });

        } catch (err) {
            console.error('Error starting speech:', err);
            setError('Could not access microphone. Please check your permissions.');
            setAppStatus('error');
        }
    };

    const handleStopSpeech = () => {
        setAppStatus('processing_review');
        console.log("User stopped speech. Stopping microphone input, waiting for evaluation.");
        
        // Stop sending audio, but keep the session open to receive the evaluation
        cleanupAudio(false);
    };

    const handleReset = () => {
        setAppStatus('idle');
        setTopic('');
        setUserTranscript('');
        setFeedbackTranscript('');
        setError('');
        cleanupAudio(true);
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
