import { BaseAgent } from './base-agent';
import { publishToLinkedIn, isLinkedInConfigured } from '../integrations/linkedin';
import { LinkedInPostsRepo } from '../db/repositories';

export class ContentAgent extends BaseAgent {
    constructor() {
        super('content');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const shouldPublish = inputData?.publish === true;

        const prompt = `
Eres un content creator especializado en LinkedIn para empresas tech.

Tarea: ${description}
${inputData ? `\nBrief: ${JSON.stringify(inputData)}` : ''}

Genera un post de LinkedIn que:
1. Tenga un hook poderoso en la primera línea
2. Use storytelling con datos concretos
3. Incluya emojis estratégicos (no exagerar)
4. Tenga un CTA claro al final
5. Máximo 1300 caracteres
6. Use saltos de línea para legibilidad

Responde en JSON:
{
  "post": "el post completo listo para publicar",
  "hashtags": ["#hashtag1", "#hashtag2"],
  "best_time_to_post": "horario sugerido",
  "engagement_prediction": "low|medium|high",
  "notes": "notas adicionales"
}
`;

        const response = await this.think(prompt);

        try {
            const parsed = JSON.parse(response.content.replace(/```json?\n?/g, '').replace(/```/g, '').trim());

            const postContent: string = parsed.post || response.content;
            const hashtags: string[] = parsed.hashtags || [];

            // Intentar publicar en LinkedIn
            let publishStatus: 'draft' | 'published' | 'failed' = 'draft';
            let linkedInPostId: string | undefined;
            let publishError: string | undefined;

            if (shouldPublish && isLinkedInConfigured()) {
                const result = await publishToLinkedIn(postContent, hashtags);
                if (result.success) {
                    publishStatus = 'published';
                    linkedInPostId = result.post_id;
                    console.log(`[Content] Published to LinkedIn: ${linkedInPostId}`);
                } else {
                    publishStatus = 'failed';
                    publishError = result.error;
                    console.error(`[Content] LinkedIn publish failed: ${publishError}`);
                }
            } else if (shouldPublish && !isLinkedInConfigured()) {
                console.warn('[Content] publish=true but LinkedIn not configured — saving as draft');
            }

            // Guardar en la DB
            await LinkedInPostsRepo.save({
                task_id: task.id as string,
                request_id: task.request_id as string,
                content: postContent,
                hashtags,
                linkedin_post_id: linkedInPostId,
                status: publishStatus,
                error_message: publishError,
            });

            const summary = {
                ...parsed,
                linkedin_status: publishStatus,
                linkedin_post_id: linkedInPostId,
            };

            return JSON.stringify(summary);
        } catch {
            return response.content;
        }
    }
}
