import { useMutation } from '@tanstack/react-query';
import { BlossomUploader } from '@nostrify/nostrify/uploaders';

import { NSecSigner } from '@nostrify/nostrify';
import { generateSecretKey } from 'nostr-tools';
import { useCurrentUser } from './useCurrentUser';

export const BLOSSOM_ORIGIN = 'https://blossom.primal.net';

export function useUploadFile({ ephemeral = false } = {}) {
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async (file: File) => {
      const signer = ephemeral ? new NSecSigner(generateSecretKey()) : user?.signer;
      if (!signer) {
        throw new Error('Must be logged in to upload files');
      }

      const uploader = new BlossomUploader({
        servers: [BLOSSOM_ORIGIN],
        signer,
      });

      const tags = await uploader.upload(file, { signal: AbortSignal.timeout(60000) });
      return tags;
    },
  });
}
