#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

// Configuration
const config = {
  apiBaseUrl: process.env.PROFILE_QUESTIONS_API_URL || "http://localhost:3000",
  apiKey: process.env.PROFILE_QUESTIONS_API_KEY || "",
};

// Types
type ProfileQuestionType = "free_form" | "multiple_choice" | "yes_no" | "fill_in_blank";
type ProfileQuestionSource = "profile_optimizer" | "admin" | "onboarding" | "survey";

interface ProfileQuestion {
  id: string;
  questionText: string;
  description: string | null;
  questionType: ProfileQuestionType;
  options: string[] | null;
  allowMultiple: boolean;
  fillInBlankTemplate: string | null;
  source: ProfileQuestionSource;
  category: string | null;
  displayOrder: number;
}

interface ProfileAnswer {
  questionId: string;
  questionText: string;
  questionType: ProfileQuestionType;
  category: string | null;
  textValue: string | null;
  booleanValue: boolean | null;
  selectedOptions: string[] | null;
  updatedAt: string;
}

// Validation schemas
const questionTypeSchema = z.enum(["free_form", "multiple_choice", "yes_no", "fill_in_blank"]);
const questionSourceSchema = z.enum(["profile_optimizer", "admin", "onboarding", "survey"]);

const createQuestionSchema = z.object({
  questionText: z.string().min(1).max(500),
  description: z.string().max(1000).optional(),
  questionType: questionTypeSchema,
  options: z.array(z.string()).min(2).optional(),
  allowMultiple: z.boolean().default(false),
  fillInBlankTemplate: z.string().optional(),
  source: questionSourceSchema,
  category: z.string().max(100).optional(),
  displayOrder: z.number().default(0),
  isActive: z.boolean().default(true),
});

const submitAnswerSchema = z.object({
  questionId: z.string().uuid(),
  textValue: z.string().max(5000).optional(),
  booleanValue: z.boolean().optional(),
  selectedOptions: z.array(z.string()).optional(),
  answerSource: questionSourceSchema,
});

const batchSubmitAnswersSchema = z.object({
  answers: z.array(submitAnswerSchema).min(1).max(50),
});

// API helper functions
async function apiRequest<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const url = `${config.apiBaseUrl}${endpoint}`;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (config.apiKey) {
    headers["Authorization"] = `Bearer ${config.apiKey}`;
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (!response.ok) {
    const errorText = await response.text();
    let errorMessage: string;
    try {
      const errorJson = JSON.parse(errorText);
      errorMessage = errorJson.error || errorJson.message || errorText;
    } catch {
      errorMessage = errorText;
    }
    throw new Error(`API Error (${response.status}): ${errorMessage}`);
  }

  return response.json();
}

// Tool implementations
async function listQuestions(params: {
  source: ProfileQuestionSource;
  category?: string;
  questionType?: ProfileQuestionType;
  activeOnly?: boolean;
  page?: number;
  limit?: number;
}): Promise<{ questions: ProfileQuestion[] }> {
  const searchParams = new URLSearchParams();
  searchParams.set("source", params.source);
  if (params.category) searchParams.set("category", params.category);
  if (params.questionType) searchParams.set("questionType", params.questionType);
  if (params.activeOnly !== undefined) searchParams.set("activeOnly", String(params.activeOnly));
  if (params.page !== undefined) searchParams.set("page", String(params.page));
  if (params.limit !== undefined) searchParams.set("limit", String(params.limit));

  return apiRequest<{ questions: ProfileQuestion[] }>(
    `/api/profile/questions?${searchParams.toString()}`
  );
}

async function createQuestion(
  input: z.infer<typeof createQuestionSchema>
): Promise<{ question: ProfileQuestion }> {
  return apiRequest<{ question: ProfileQuestion }>("/api/profile/questions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

async function getAnswers(params: {
  source?: ProfileQuestionSource;
}): Promise<{ answers: ProfileAnswer[] }> {
  const searchParams = new URLSearchParams();
  if (params.source) searchParams.set("source", params.source);

  const queryString = searchParams.toString();
  const endpoint = queryString
    ? `/api/profile/answers?${queryString}`
    : "/api/profile/answers";

  return apiRequest<{ answers: ProfileAnswer[] }>(endpoint);
}

async function submitAnswer(
  input: z.infer<typeof submitAnswerSchema>
): Promise<{ answer: unknown }> {
  return apiRequest<{ answer: unknown }>("/api/profile/answers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

async function batchSubmitAnswers(
  input: z.infer<typeof batchSubmitAnswersSchema>
): Promise<{
  successful: Array<{ questionId: string; success: true; answerId: string }>;
  failed: Array<{ questionId: string; success: false; error: string }>;
  totalProcessed: number;
}> {
  return apiRequest("/api/profile/answers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

// Create server
const server = new Server(
  {
    name: "profile-questions-mcp",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Define tools
const tools = [
  {
    name: "list_questions",
    description: "List profile questions by source. Use this to discover available questions before submitting answers.",
    inputSchema: {
      type: "object" as const,
      properties: {
        source: {
          type: "string",
          enum: ["profile_optimizer", "admin", "onboarding", "survey"],
          description: "The source/app that created the questions",
        },
        category: {
          type: "string",
          description: "Optional category to filter by",
        },
        questionType: {
          type: "string",
          enum: ["free_form", "multiple_choice", "yes_no", "fill_in_blank"],
          description: "Optional question type to filter by",
        },
        activeOnly: {
          type: "boolean",
          description: "Only return active questions (default: true)",
        },
        page: {
          type: "number",
          description: "Page number (0-indexed)",
        },
        limit: {
          type: "number",
          description: "Items per page (default: 50)",
        },
      },
      required: ["source"],
    },
  },
  {
    name: "create_question",
    description: "Create a new profile question. Questions can be free-form text, multiple choice, yes/no, or fill-in-the-blank.",
    inputSchema: {
      type: "object" as const,
      properties: {
        questionText: {
          type: "string",
          description: "The question text (1-500 characters)",
        },
        description: {
          type: "string",
          description: "Optional description for the question (max 1000 characters)",
        },
        questionType: {
          type: "string",
          enum: ["free_form", "multiple_choice", "yes_no", "fill_in_blank"],
          description: "The type of question",
        },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Required for multiple_choice: array of at least 2 options",
        },
        allowMultiple: {
          type: "boolean",
          description: "For multiple_choice: allow selecting multiple options (default: false)",
        },
        fillInBlankTemplate: {
          type: "string",
          description: "Required for fill_in_blank: template containing {blank} placeholder",
        },
        source: {
          type: "string",
          enum: ["profile_optimizer", "admin", "onboarding", "survey"],
          description: "The source/app creating the question",
        },
        category: {
          type: "string",
          description: "Optional category for organizing questions (max 100 characters)",
        },
        displayOrder: {
          type: "number",
          description: "Order for displaying questions (default: 0)",
        },
        isActive: {
          type: "boolean",
          description: "Whether the question is active (default: true)",
        },
      },
      required: ["questionText", "questionType", "source"],
    },
  },
  {
    name: "get_my_answers",
    description: "Get the current user's answers to profile questions. Requires authentication.",
    inputSchema: {
      type: "object" as const,
      properties: {
        source: {
          type: "string",
          enum: ["profile_optimizer", "admin", "onboarding", "survey"],
          description: "Optional: filter answers by source",
        },
      },
      required: [],
    },
  },
  {
    name: "submit_answer",
    description: "Submit an answer to a profile question. The answer type must match the question type.",
    inputSchema: {
      type: "object" as const,
      properties: {
        questionId: {
          type: "string",
          description: "UUID of the question to answer",
        },
        textValue: {
          type: "string",
          description: "For free_form or fill_in_blank questions: the text answer (max 5000 chars)",
        },
        booleanValue: {
          type: "boolean",
          description: "For yes_no questions: true or false",
        },
        selectedOptions: {
          type: "array",
          items: { type: "string" },
          description: "For multiple_choice questions: array of selected option(s)",
        },
        answerSource: {
          type: "string",
          enum: ["profile_optimizer", "admin", "onboarding", "survey"],
          description: "The source/app submitting the answer",
        },
      },
      required: ["questionId", "answerSource"],
    },
  },
  {
    name: "batch_submit_answers",
    description: "Submit multiple answers at once (up to 50). Useful for completing questionnaires.",
    inputSchema: {
      type: "object" as const,
      properties: {
        answers: {
          type: "array",
          items: {
            type: "object",
            properties: {
              questionId: {
                type: "string",
                description: "UUID of the question to answer",
              },
              textValue: {
                type: "string",
                description: "For free_form or fill_in_blank questions",
              },
              booleanValue: {
                type: "boolean",
                description: "For yes_no questions",
              },
              selectedOptions: {
                type: "array",
                items: { type: "string" },
                description: "For multiple_choice questions",
              },
              answerSource: {
                type: "string",
                enum: ["profile_optimizer", "admin", "onboarding", "survey"],
                description: "The source/app submitting the answer",
              },
            },
            required: ["questionId", "answerSource"],
          },
          description: "Array of answers to submit (1-50 items)",
        },
      },
      required: ["answers"],
    },
  },
];

// Handle tool listing
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "list_questions": {
        const params = args as {
          source: ProfileQuestionSource;
          category?: string;
          questionType?: ProfileQuestionType;
          activeOnly?: boolean;
          page?: number;
          limit?: number;
        };

        if (!params.source) {
          throw new McpError(ErrorCode.InvalidParams, "source is required");
        }

        const result = await listQuestions(params);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "create_question": {
        const validated = createQuestionSchema.parse(args);

        // Additional validation
        if (validated.questionType === "multiple_choice" && (!validated.options || validated.options.length < 2)) {
          throw new McpError(
            ErrorCode.InvalidParams,
            "multiple_choice questions require at least 2 options"
          );
        }

        if (validated.questionType === "fill_in_blank" &&
            (!validated.fillInBlankTemplate || !validated.fillInBlankTemplate.includes("{blank}"))) {
          throw new McpError(
            ErrorCode.InvalidParams,
            "fill_in_blank questions require a fillInBlankTemplate containing {blank}"
          );
        }

        const result = await createQuestion(validated);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_my_answers": {
        const params = args as { source?: ProfileQuestionSource };
        const result = await getAnswers(params);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "submit_answer": {
        const validated = submitAnswerSchema.parse(args);
        const result = await submitAnswer(validated);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "batch_submit_answers": {
        const validated = batchSubmitAnswersSchema.parse(args);
        const result = await batchSubmitAnswers(validated);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      default:
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Validation error: ${error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")}`
      );
    }
    if (error instanceof McpError) {
      throw error;
    }
    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : "Unknown error"
    );
  }
});

// Run server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Profile Questions MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
