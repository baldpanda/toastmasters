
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
