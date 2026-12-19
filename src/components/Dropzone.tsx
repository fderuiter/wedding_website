'use client';

import React, { useState, useRef, useId } from 'react';
import { Icon } from '@/components/ui/Icon';
import { UploadAlert } from '@/components/ui/UploadStatus';
import { cn } from '@/utils/cn';
import { apiClient } from '@/lib/apiClient';
import {
  MAX_UPLOAD_SIZE,
  ACCEPTED_IMAGE_TYPES,
  ALLOWED_EXTENSIONS,
} from '@/utils/uploadValidation';
import { getFileExtension } from '@/utils/guestPhotoValidation';

interface DropzoneProps extends Omit<React.ComponentPropsWithRef<'div'>, 'onError'> {
  uploadUrl?: string | null;
  maxSize?: number;
  acceptTypes?: string[];
  allowedExtensions?: string[];
  validate?: (file: File) => string | null;
  onUploadSuccess?: (url: string, file: File) => void;
  onUploadError?: (error: string) => void;
  onFileSelect?: (file: File) => void;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  busy?: boolean;
  busyLabel?: string;
  error?: string | null;
  disabled?: boolean;
  inputAriaLabel?: string;
  className?: string;
}

function Dropzone({
  uploadUrl = '/api/admin/upload',
  maxSize = MAX_UPLOAD_SIZE,
  acceptTypes = ACCEPTED_IMAGE_TYPES,
  allowedExtensions = ALLOWED_EXTENSIONS,
  validate,
  onUploadSuccess,
  onUploadError,
  onFileSelect,
  label = 'Drag and drop an image file here, or click to browse',
  hint = 'Supports JPG, PNG, and ICO files up to 5MB',
  busy = false,
  busyLabel = 'Uploading image...',
  error: externalError,
  disabled = false,
  inputAriaLabel,
  className,
  ref,
  ...props
}: DropzoneProps) {
  const [isDragActive, setIsDragActive] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptId = useId();
  const hintId = useId();
  const errorId = useId();

  const isBusy = isUploading || busy;
  const activeError = externalError !== undefined ? externalError : error;
  const hasHint = Boolean(hint) && !isBusy;
  const describedBy =
    [hasHint ? hintId : null, activeError ? errorId : null].filter(Boolean).join(' ') ||
    undefined;

  const validateFile = (file: File): string | null => {
    if (validate) {
      return validate(file);
    }

    if (file.size > maxSize) {
      return 'File size exceeds 5MB limit';
    }

    const ext = getFileExtension(file.name);
    const isTypeValid = acceptTypes.includes(file.type);
    const isExtValid = allowedExtensions.includes(ext);

    if (!isTypeValid && !isExtValid) {
      return 'Invalid file format. Only JPG, PNG, and ICO are supported';
    }

    return null;
  };

  const handleFile = async (file: File) => {
    setError(null);

    const validationError = validateFile(file);
    if (validationError) {
      setError(validationError);
      if (onUploadError) {
        onUploadError(validationError);
      }
      return;
    }

    if (onFileSelect) {
      onFileSelect(file);
    }

    if (!uploadUrl) {
      return;
    }

    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const data = await apiClient.post<{ url: string }>(uploadUrl, formData);
      if (onUploadSuccess) {
        onUploadSuccess(data.url, file);
      }
    } catch (err: any) {
      const errorMsg = err.message || 'Upload failed. Please try again.';
      setError(errorMsg);
      if (onUploadError) {
        onUploadError(errorMsg);
      }
    } finally {
      setIsUploading(false);
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled && !isBusy) {
      setIsDragActive(true);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled && !isBusy) {
      setIsDragActive(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const relatedTarget = e.relatedTarget as Node | null;
    if (relatedTarget && e.currentTarget.contains(relatedTarget)) {
      return;
    }
    setIsDragActive(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragActive(false);

    if (disabled || isBusy) return;

    const droppedFiles = e.dataTransfer.files;
    if (droppedFiles && droppedFiles.length > 0) {
      handleFile(droppedFiles[0]);
    }
  };

  const handleClick = () => {
    if (!disabled && !isBusy && fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.key === 'Enter' || e.key === ' ') && !disabled && !isBusy) {
      e.preventDefault();
      handleClick();
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = e.target.files;
    if (selectedFiles && selectedFiles.length > 0) {
      handleFile(selectedFiles[0]);
    }
    // Reset input value so re-selecting the same file triggers onChange
    e.target.value = '';
  };

  return (
    <div className="w-full">
      <input
        ref={fileInputRef}
        type="file"
        accept={allowedExtensions.join(',')}
        onChange={handleInputChange}
        disabled={disabled || isBusy}
        tabIndex={-1}
        aria-hidden="true"
        aria-label={inputAriaLabel}
        style={{ display: 'none' }}
        className="hidden"
        data-testid="dropzone-file-input"
      />

      <div className="relative">
        <div
          ref={ref}
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled || isBusy}
          aria-labelledby={promptId}
          aria-describedby={describedBy}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            'relative flex flex-col items-center justify-center px-6 pt-6 border-2 border-dashed rounded-xl transition-colors cursor-pointer text-center select-none focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-2',
            hasHint ? 'pb-20 sm:pb-16' : 'pb-6',
            isDragActive
              ? 'border-rose-500 bg-rose-50/50 dark:bg-rose-950/20'
              : 'border-gray-300 dark:border-gray-700 hover:border-rose-400 dark:hover:border-rose-500 bg-gray-50/50 dark:bg-gray-800/50',
            (disabled || isBusy) && 'opacity-60 cursor-not-allowed pointer-events-none',
            activeError && 'border-red-500 dark:border-red-500 bg-red-50/30 dark:bg-red-950/20',
            className
          )}
          {...props}
        >
          <Icon
            name={isBusy ? 'Loader2' : 'UploadCloud'}
            className={cn(
              'h-10 w-10 mb-2 text-muted-text',
              isBusy && 'animate-spin text-rose-500'
            )}
          />

          <p id={promptId} className="text-sm font-medium text-gray-700 dark:text-gray-200">
            {isBusy ? busyLabel : label}
          </p>
        </div>

        {hasHint && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-6 pb-5 text-center select-none">
            <p id={hintId} className="text-xs text-gray-600 dark:text-gray-400">
              {hint}
            </p>
          </div>
        )}
      </div>

      {activeError && (
        <UploadAlert id={errorId} className="mt-2 text-sm">
          {activeError}
        </UploadAlert>
      )}
    </div>
  );
}

export default Dropzone;
