import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Card,
  Text,
  Button,
  makeStyles,
  tokens,
  Spinner,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
} from '@fluentui/react-components';
import { ArrowUpload24Regular } from '@fluentui/react-icons';
import { receiptsApi } from '../../services/api';
import { readReceipt } from '../../services/receiptReading';
import { failureMessage } from '../../services/tasks';
import type { Receipt, ReceiptReading } from '../../types';

const useStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
  },
  uploadArea: {
    border: `2px dashed ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: tokens.spacingVerticalXXL,
    textAlign: 'center',
    cursor: 'pointer',
    transition: 'all 0.2s ease',
    '&:hover': {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
  },
  uploadAreaActive: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
  },
  fileInput: {
    display: 'none',
  },
  preview: {
    maxWidth: '100%',
    maxHeight: '400px',
    objectFit: 'contain',
    marginTop: tokens.spacingVerticalM,
  },
  buttons: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalM,
    marginTop: tokens.spacingVerticalM,
  },
});

interface ReceiptUploadProps {
  /** `reading` is null when the receipt is stored but the details are to be typed in */
  onComplete?: (receipt: Receipt, reading: ReceiptReading | null) => void;
}

const ReceiptUpload: React.FC<ReceiptUploadProps> = ({ onComplete }) => {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState<'uploading' | 'reading' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Bumped to stop waiting, when the screen is left
  const attempt = useRef(0);
  useEffect(() => () => { attempt.current += 1; }, []);

  /** Stores the file, if that has not been done yet, and has it read. */
  const handleRead = async () => {
    if (!selectedFile) return;
    const mine = ++attempt.current;
    const cancelled = () => attempt.current !== mine;
    setError(null);
    let stored = receipt;
    try {
      if (!stored) {
        setBusy('uploading');
        stored = (await receiptsApi.upload(selectedFile)).data;
        if (cancelled()) return;
        setReceipt(stored);
        queryClient.invalidateQueries({ queryKey: ['receipts'] });
      }
      setBusy('reading');
      const reading = await readReceipt(stored.id, cancelled);
      if (cancelled()) return;
      onComplete?.(stored, reading);
    } catch (err) {
      if (!cancelled()) setError(failureMessage(err));
    }
    if (!cancelled()) setBusy(null);
  };

  const handleFileSelect = (file: File) => {
    if (!file || busy) return;

    // Validate file type
    const validTypes = ['image/jpeg', 'image/png', 'application/pdf'];
    if (!validTypes.includes(file.type)) {
      alert('Please upload a JPG, PNG, or PDF file');
      return;
    }

    setSelectedFile(file);
    setReceipt(null);
    setError(null);

    // Create preview for images
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => {
        setPreviewUrl(e.target?.result as string);
      };
      reader.readAsDataURL(file);
    } else {
      setPreviewUrl(null);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileSelect(file);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileSelect(file);
    }
  };

  return (
    <div className={styles.container}>
      <Card>
        <div
          className={`${styles.uploadArea} ${isDragging ? styles.uploadAreaActive : ''}`}
          onClick={() => document.getElementById('file-input')?.click()}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <ArrowUpload24Regular />
          <Text size={500} weight="semibold" block style={{ marginTop: tokens.spacingVerticalM }}>
            {selectedFile ? selectedFile.name : 'Click or drag to upload receipt'}
          </Text>
          <Text size={300} block style={{ marginTop: tokens.spacingVerticalS }}>
            Supports JPG, PNG, and PDF files
          </Text>
        </div>
        <input
          id="file-input"
          type="file"
          accept="image/jpeg,image/png,application/pdf"
          onChange={handleFileInputChange}
          className={styles.fileInput}
        />

        {previewUrl && (
          <img src={previewUrl} alt="Receipt preview" className={styles.preview} />
        )}

        {busy && (
          <div style={{ textAlign: 'center', marginTop: tokens.spacingVerticalM }}>
            <Spinner label={busy === 'uploading' ? 'Uploading...' : 'Reading the receipt...'} />
          </div>
        )}

        {error && (
          <MessageBar intent="error" style={{ marginTop: tokens.spacingVerticalM }}>
            <MessageBarBody>
              <MessageBarTitle>{receipt ? 'Not read' : 'Not uploaded'}</MessageBarTitle>
              {error}
            </MessageBarBody>
          </MessageBar>
        )}

        {selectedFile && !busy && (
          <div className={styles.buttons}>
            <Button appearance="primary" onClick={handleRead}>
              {error ? 'Try again' : 'Upload and read receipt'}
            </Button>
            {receipt && (
              <Button onClick={() => onComplete?.(receipt, null)}>
                Type it in (receipt stays attached)
              </Button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
};

export default ReceiptUpload;
