import { GoogleGenAI } from "@google/genai";

const API_KEY = process.env.API_KEY;
if (!API_KEY) {
  throw new Error("API_KEY environment variable is not set");
}

const ai = new GoogleGenAI({ apiKey: API_KEY });

export const generateTableTopic = async (): Promise<string> => {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: "Generate one creative and engaging table topic question suitable for a Toastmasters meeting. The question should be open-ended and allow for a variety of personal stories or opinions. Make it a single sentence.",
    });
    return response.text.trim();
  } catch (error) {
    console.error("Error generating table topic:", error);
    return "Failed to generate a topic. Please try again.";
  }
};

export const getSpeechEvaluation = async (topic: string, transcript: string): Promise<string> => {
    if (!transcript) {
        return "No speech was recorded. Please try again.";
    }
    try {
        const response = await ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents: `You are an expert Toastmasters evaluator providing feedback on a Table Topics speech. The topic was: "${topic}". Here is the transcript of the speech: "${transcript}". Provide a comprehensive evaluation covering their speech structure (opening, body, conclusion), clarity, vocal variety, pacing, and use of filler words. Keep your feedback concise and under 1 minute.`,
        });
        return response.text.trim();
    } catch (error) {
        console.error("Error getting speech evaluation:", error);
        return "There was an error evaluating your speech. Please try again."
    }
};
