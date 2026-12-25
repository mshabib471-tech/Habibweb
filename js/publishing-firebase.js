// Habib iFix - Firebase Firestore & Storage Client Helper for Publishing Studio
// Uses explicit firestoreDatabaseId initialized inside /js/site-auth.js.

import { getApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
  doc,
  setDoc,
  deleteDoc,
  getDocFromServer
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import {
  getStorage,
  ref as storageRef,
  uploadBytesResumable,
  getDownloadURL,
  deleteObject
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js";
import { auth, db } from "/js/site-auth.js";

export const OperationType = Object.freeze({
  CREATE: "create",
  UPDATE: "update",
  DELETE: "delete",
  LIST: "list",
  GET: "get",
  WRITE: "write"
});

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      emailVerified: Boolean(auth.currentUser?.emailVerified),
      isAnonymous: Boolean(auth.currentUser?.isAnonymous)
    },
    operationType,
    path
  };
  console.warn("Firestore Sync Notice:", JSON.stringify(errInfo));
  return errInfo;
}

export async function testConnection() {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      return { ok: false, error: "Firebase client is offline. Check network connectivity." };
    }
    // Permission error or missing test doc still confirms live Firestore connectivity
    return { ok: true };
  }
}

function getStorageInstance() {
  try {
    return getStorage(getApp());
  } catch (e) {
    return null;
  }
}

export async function uploadToFirebaseStorage(file, folder = "publishing", onProgress = null) {
  const storage = getStorageInstance();
  if (!storage) {
    throw new Error("Firebase Storage is not available in this browser session.");
  }
  const safeFile = String(file.name || "asset").replace(/[^\w.\-]/g, "_").slice(0, 90);
  const path = `${folder}/${Date.now()}_${safeFile}`;
  const fileRef = storageRef(storage, path);

  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(fileRef, file, {
      contentType: file.type || "application/octet-stream"
    });
    task.on(
      "state_changed",
      (snapshot) => {
        if (typeof onProgress === "function" && snapshot.totalBytes > 0) {
          onProgress(Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100));
        }
      },
      (error) => reject(error),
      async () => {
        try {
          const url = await getDownloadURL(task.snapshot.ref);
          resolve({ url, storagePath: path });
        } catch (err) {
          reject(err);
        }
      }
    );
  });
}

export async function deleteFromFirebaseStorage(storagePath) {
  if (!storagePath) return;
  const storage = getStorageInstance();
  if (!storage) return;
  try {
    await deleteObject(storageRef(storage, storagePath));
  } catch (err) {
    console.warn("Firebase Storage delete notice:", err?.message || err);
  }
}

function sanitizeDocPayload(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined) continue;
    out[k] = v;
  }
  return out;
}

export async function syncBlogPostToFirestore(post) {
  if (!post || !post.id) return false;
  const path = `blogPosts/${post.id}`;
  try {
    await setDoc(doc(db, "blogPosts", String(post.id)), sanitizeDocPayload({
      title: String(post.title || ""),
      slug: String(post.slug || ""),
      shortDescription: String(post.shortDescription || ""),
      contentHtml: String(post.contentHtml || ""),
      featuredImage: String(post.featuredImage || ""),
      videoUrl: String(post.videoUrl || ""),
      category: String(post.category || "General"),
      tags: Array.isArray(post.tags) ? post.tags : [],
      hashtags: Array.isArray(post.hashtags) ? post.hashtags : [],
      seoTitle: String(post.seoTitle || post.title || ""),
      seoDescription: String(post.seoDescription || ""),
      status: String(post.status || "draft"),
      views: Number(post.views || 0),
      readingMinutes: Number(post.readingMinutes || 1),
      authorName: String(post.authorName || "Habib iFix Editorial"),
      publishedAt: post.publishedAt || null,
      scheduledFor: post.scheduledFor || null,
      createdAt: post.createdAt || new Date().toISOString(),
      updatedAt: post.updatedAt || new Date().toISOString()
    }), { merge: true });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
    return false;
  }
}

export async function deleteBlogPostFromFirestore(postId) {
  if (!postId) return false;
  const path = `blogPosts/${postId}`;
  try {
    await deleteDoc(doc(db, "blogPosts", String(postId)));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
    return false;
  }
}

export async function syncSocialPostToFirestore(post) {
  if (!post || !post.id) return false;
  const path = `socialPosts/${post.id}`;
  try {
    await setDoc(doc(db, "socialPosts", String(post.id)), sanitizeDocPayload({
      platform: String(post.platform || ""),
      contentType: String(post.contentType || "social"),
      title: String(post.title || ""),
      caption: String(post.caption || ""),
      description: String(post.description || ""),
      imageUrl: String(post.imageUrl || ""),
      videoUrl: String(post.videoUrl || ""),
      thumbnailUrl: String(post.thumbnailUrl || ""),
      linkUrl: String(post.linkUrl || ""),
      tags: Array.isArray(post.tags) ? post.tags : [],
      hashtags: Array.isArray(post.hashtags) ? post.hashtags : [],
      category: String(post.category || "Social"),
      visibility: String(post.visibility || "public"),
      allowComments: Boolean(post.allowComments !== false),
      allowDuet: Boolean(post.allowDuet !== false),
      allowStitch: Boolean(post.allowStitch !== false),
      status: String(post.status || "draft"),
      scheduledFor: post.scheduledFor || null,
      publishedAt: post.publishedAt || null,
      externalPostId: String(post.externalPostId || ""),
      externalUrl: String(post.externalUrl || ""),
      lastError: String(post.lastError || ""),
      views: Number(post.views || 0),
      createdAt: post.createdAt || new Date().toISOString(),
      updatedAt: post.updatedAt || new Date().toISOString()
    }), { merge: true });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
    return false;
  }
}

export async function deleteSocialPostFromFirestore(postId) {
  if (!postId) return false;
  const path = `socialPosts/${postId}`;
  try {
    await deleteDoc(doc(db, "socialPosts", String(postId)));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
    return false;
  }
}

export async function syncMediaToFirestore(media) {
  if (!media || !media.id) return false;
  const path = `mediaLibrary/${media.id}`;
  try {
    await setDoc(doc(db, "mediaLibrary", String(media.id)), sanitizeDocPayload({
      fileName: String(media.fileName || "asset"),
      mediaType: String(media.mediaType || "image"),
      mimeType: String(media.mimeType || ""),
      sizeBytes: Number(media.sizeBytes || 0),
      url: String(media.url || ""),
      storageProvider: String(media.storageProvider || "firebase_storage"),
      storagePath: String(media.storagePath || ""),
      uploadedBy: String(media.uploadedBy || auth.currentUser?.email || ""),
      uploadedAt: media.uploadedAt || new Date().toISOString()
    }), { merge: true });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
    return false;
  }
}

export async function deleteMediaFromFirestore(mediaId) {
  if (!mediaId) return false;
  const path = `mediaLibrary/${mediaId}`;
  try {
    await deleteDoc(doc(db, "mediaLibrary", String(mediaId)));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
    return false;
  }
}
