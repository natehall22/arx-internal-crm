'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { useState, useEffect } from 'react'
import Nav from '@/components/Nav'
import GopherSuggestion from '@/components/gopher/GopherSuggestion'
import Link from 'next/link'
import type { Notification } from '@/lib/types/database'
import { refreshNotifications } from '@/hooks/useRealtimeUpdates'

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [filter, setFilter] = useState<'all' | 'unread'>('all')

  const fetchNotifications = async () => {
    try {
      const params = new URLSearchParams({ limit: '50' })
      if (filter === 'unread') {
        params.set('unread', 'true')
      }
      
      const res = await fetch(`/api/notifications?${params}`)
      setLoadFailed(!res.ok)
      if (res.ok) {
        const data = await res.json()
        setNotifications(data.notifications)
      }
    } catch (error) {
      console.error('Failed to fetch notifications:', error)
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchNotifications()
  }, [filter])

  const markAsRead = async (ids?: string[]) => {
    try {
      await fetch('/api/notifications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ids ? { notification_ids: ids } : { mark_all: true }),
      })
      fetchNotifications()
      refreshNotifications()
    } catch (error) {
      console.error('Failed to mark as read:', error)
    }
  }

  const getNotificationIcon = (type: string, outcome?: string) => {
    if (type === 'inspection_outcome') {
      const iconColors: Record<string, { bg: string; text: string }> = {
        sale: { bg: 'bg-green-100', text: 'text-green-600' },
        moving_to_close: { bg: 'bg-green-100', text: 'text-green-600' },
        said_no: { bg: 'bg-gray-100', text: 'text-ink' },
        not_home: { bg: 'bg-red-100', text: 'text-red-600' },
        rescheduled: { bg: 'bg-amber-100', text: 'text-amber-600' },
        no_problems_found: { bg: 'bg-blue-100', text: 'text-blue-600' },
        needs_repair: { bg: 'bg-orange-100', text: 'text-orange-600' },
      }
      const colors = iconColors[outcome || ''] || { bg: 'bg-blue-100', text: 'text-blue-600' }
      
      return (
        <div className={`w-12 h-12 rounded-full ${colors.bg} flex items-center justify-center`}>
          <svg className={`w-6 h-6 ${colors.text}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>
        </div>
      )
    }
    
    if (type === 'reschedule') {
      return (
        <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center">
          <svg className="w-6 h-6 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
        </div>
      )
    }
    
    return (
      <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center">
        <svg className="w-6 h-6 text-ink" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
      </div>
    )
  }

  const formatTime = (dateString: string) => {
    const date = new Date(dateString)
    const now = new Date()
    const diff = now.getTime() - date.getTime()
    const minutes = Math.floor(diff / 60000)
    const hours = Math.floor(diff / 3600000)
    const days = Math.floor(diff / 86400000)

    if (minutes < 1) return 'Just now'
    if (minutes < 60) return `${minutes} minute${minutes !== 1 ? 's' : ''} ago`
    if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''} ago`
    if (days < 7) return `${days} day${days !== 1 ? 's' : ''} ago`
    return date.toLocaleDateString('en-US', { 
      month: 'short', 
      day: 'numeric',
      year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined 
    })
  }

  const unreadCount = notifications.filter(n => !n.read_at).length

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div className="max-w-3xl mx-auto px-4 py-4 sm:py-8">
        {/* Header */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 sm:mb-6">
          <div>
            <h1 className="look-h1 text-ui-title text-ink">Notifications</h1>
            <p className="text-ink text-sm mt-1">
              {unreadCount > 0 ? `${unreadCount} unread` : 'All caught up!'}
            </p>
          </div>
          <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-between">
            {/* Filter Toggle */}
            <div className="flex bg-gray-100 rounded-lg p-1">
              <button
                onClick={() => setFilter('all')}
                className={`px-3 py-1.5 text-sm font-medium rounded-md transition max-sm:min-h-tap max-sm:min-w-16 ${
                  filter === 'all' ? 'bg-white shadow text-ink' : 'text-ink hover:text-gray-900'
                }`}
              >
                All
              </button>
              <button
                onClick={() => setFilter('unread')}
                className={`px-3 py-1.5 text-sm font-medium rounded-md transition max-sm:min-h-tap max-sm:min-w-16 ${
                  filter === 'unread' ? 'bg-white shadow text-ink' : 'text-ink hover:text-gray-900'
                }`}
              >
                Unread
              </button>
            </div>
            
            {unreadCount > 0 && (
              <button
                onClick={() => markAsRead()}
                className="px-4 py-2 text-sm font-medium text-brand-700 hover:text-brand-800 hover:bg-brand-50 rounded-lg transition max-sm:min-h-tap"
              >
                Mark all read
              </button>
            )}
          </div>
        </div>

        {/* Notifications List */}
        <div className="look-card rounded-card border border-surface-line bg-surface shadow-card overflow-hidden">
          {loading ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-700 mx-auto"></div>
              <p className="text-ink mt-2">Loading notifications...</p>
            </div>
          ) : loadFailed ? (
            <LoadFailed what="notifications" onRetry={() => { setLoading(true); void fetchNotifications() }} />
          ) : notifications.length === 0 ? (
            <div className="p-12 text-center">
              <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                </svg>
              </div>
              <h3 className="text-lg font-medium text-ink mb-1">No notifications</h3>
              <p className="text-ink">
                {filter === 'unread' ? "You're all caught up!" : "You don't have any notifications yet."}
              </p>
            </div>
          ) : (
            <div className="divide-y">
              {notifications.map((notification) => {
                const data = notification.data as Record<string, any> | null
                const outcome = data?.outcome
                
                return (
                  <div
                    key={notification.id}
                    onClick={() => {
                      if (!notification.read_at) markAsRead([notification.id])
                      if (notification.link_url?.startsWith('/') && /^(referral_partner|partner_owner|thread_|sisu_prize)/.test(notification.type)) {
                        window.location.assign(notification.link_url)
                      }
                    }}
                    className={`p-4 transition cursor-pointer ${
                      !notification.read_at ? 'bg-blue-50 font-semibold' : 'hover:bg-inset'
                    }`}
                  >
                    <div className="flex gap-4">
                      {getNotificationIcon(notification.type, outcome)}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <p className={`min-w-0 break-words text-sm ${!notification.read_at ? 'font-semibold' : 'font-medium'} text-ink`}>
                            {notification.title}
                          </p>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span className="text-sm font-normal text-ink">
                              {formatTime(notification.created_at)}
                            </span>
                            {!notification.read_at && (
                              <div className="w-2 h-2 bg-brand-700 rounded-full" />
                            )}
                          </div>
                        </div>
                        {notification.type.startsWith('gopher_') ? <GopherSuggestion n={notification} /> : notification.body && (
                          <div className="mt-1 break-words text-sm text-ink whitespace-pre-line">
                            {/* Who, what and where each on a line. */}
                            {notification.body.split(/ · | - /).join('\n')}
                          </div>
                        )}
                        
                        {/* Action buttons based on notification type */}
                        {notification.type === 'inspection_outcome' && data?.lead_id && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <Link
                              href={`/leads/${data.lead_id}`}
                              className="text-sm px-3 py-1.5 bg-brand-100 text-brand-800 rounded-lg hover:bg-brand-200 transition max-sm:inline-flex max-sm:min-h-tap max-sm:items-center max-sm:text-sm"
                              onClick={(e) => e.stopPropagation()}
                            >
                              View Lead
                            </Link>
                            {data?.opportunity_id && (
                              <Link
                                href={`/opportunities/${data.opportunity_id}`}
                                className="text-sm px-3 py-1.5 bg-gray-100 text-ink rounded-lg hover:bg-gray-200 transition max-sm:inline-flex max-sm:min-h-tap max-sm:items-center max-sm:text-sm"
                                onClick={(e) => e.stopPropagation()}
                              >
                                View Opportunity
                              </Link>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Back to Dashboard */}
        <div className="mt-6 text-center">
          <Link href="/dashboard" className="text-brand-700 hover:text-brand-800 text-sm font-medium max-sm:inline-flex max-sm:min-h-tap max-sm:items-center">
            ← Back to Dashboard
          </Link>
        </div>
      </div>
    </div>
  )
}
