export interface LinkedInPostResult {
    success: boolean;
    post_id?: string;
    error?: string;
}

export async function publishToLinkedIn(
    content: string,
    hashtags: string[] = []
): Promise<LinkedInPostResult> {
    const accessToken = process.env.LINKEDIN_ACCESS_TOKEN;
    const personId = process.env.LINKEDIN_PERSON_ID;

    if (!accessToken || !personId) {
        return { success: false, error: 'LINKEDIN_ACCESS_TOKEN or LINKEDIN_PERSON_ID not configured' };
    }

    // Combinar post con hashtags si no están ya incluidos en el contenido
    const hashtagText = hashtags.length > 0 ? `\n\n${hashtags.join(' ')}` : '';
    const fullContent = content.endsWith(hashtags[0] || '') ? content : `${content}${hashtagText}`;

    const body = {
        author: `urn:li:person:${personId}`,
        lifecycleState: 'PUBLISHED',
        specificContent: {
            'com.linkedin.ugc.ShareContent': {
                shareCommentary: {
                    text: fullContent,
                },
                shareMediaCategory: 'NONE',
            },
        },
        visibility: {
            'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
        },
    };

    try {
        const response = await fetch('https://api.linkedin.com/v2/ugcPosts', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${accessToken}`,
                'X-Restli-Protocol-Version': '2.0.0',
            },
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            const error = await response.text();
            console.error('[LinkedIn] API error:', response.status, error);
            return { success: false, error: `LinkedIn API ${response.status}: ${error}` };
        }

        const data = await response.json() as { id: string };
        return { success: true, post_id: data.id };
    } catch (err) {
        const message = (err as Error).message;
        console.error('[LinkedIn] Request failed:', message);
        return { success: false, error: message };
    }
}

export function isLinkedInConfigured(): boolean {
    return !!(process.env.LINKEDIN_ACCESS_TOKEN && process.env.LINKEDIN_PERSON_ID);
}
