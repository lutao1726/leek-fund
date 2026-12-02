import React from 'react';
import { act, render, screen } from '@testing-library/react';
import type { LeekTreeItem } from '@/../types/shim-background';
import { fetchHexin } from '@/utils/fetch';
import { useXinheData } from './services';

jest.mock('@/utils/fetch', () => ({ fetchHexin: jest.fn() }));

type Request = { signal: AbortSignal; resolve: (value: any) => void };
let requests: Request[];
const stock = (code: string) => ({ info: { code, name: code } } as LeekTreeItem);
const hot = (name: string) => ({ data: { success: true, data: {
  tagMap: 'stock', result: { indexID: ['个股热度'], title: ['个股热度'], result: [[name]] },
} } });
const empty = { data: { success: false, data: {} } };
const settle = async (items: Request[], value: any) => {
  await act(async () => { items.forEach(item => item.resolve(value)); });
};
function Probe({ code }: { code: string }) {
  const { loading, xinheData } = useXinheData(stock(code));
  return <div><span>{loading ? 'loading' : 'loaded'}</span><span>{xinheData?.hotData?.hot || 'empty'}</span></div>;
}

beforeEach(() => {
  requests = [];
  (fetchHexin as jest.Mock).mockImplementation(({ signal }) => new Promise(resolve => {
    requests.push({ signal, resolve });
  }));
});

test('switching stocks cancels the old request and ignores its late response', async () => {
  const view = render(<Probe code="sh600000" />);
  const old = requests[0];
  view.rerender(<Probe code="sh600001" />);
  expect(old.signal.aborted).toBe(true);
  await settle([requests[1]], hot('new-stock'));
  expect(requests).toHaveLength(5);
  await settle(requests.slice(2), empty);
  expect(screen.getByText('new-stock')).toBeInTheDocument();
  expect(screen.getByText('loaded')).toBeInTheDocument();

  await settle([old], hot('old-stock'));
  expect(requests).toHaveLength(5);
  expect(screen.getByText('new-stock')).toBeInTheDocument();
  expect(screen.queryByText('old-stock')).not.toBeInTheDocument();
});

test('obsolete detail requests cannot stop the new stock loading indicator', async () => {
  const view = render(<Probe code="sh600000" />);
  await settle([requests[0]], hot('old-stock'));
  expect(requests).toHaveLength(4);
  const oldDetails = requests.slice(1);
  view.rerender(<Probe code="sh600001" />);
  expect(oldDetails.every(item => item.signal.aborted)).toBe(true);
  await settle(oldDetails, empty);
  expect(screen.getByText('loading')).toBeInTheDocument();
  expect(screen.queryByText('old-stock')).not.toBeInTheDocument();

  await settle([requests[4]], hot('new-stock'));
  await settle(requests.slice(5), empty);
  expect(screen.getByText('new-stock')).toBeInTheDocument();
  expect(screen.getByText('loaded')).toBeInTheDocument();
});

test('unmounting cancels work and late replies cannot launch detail requests', async () => {
  const view = render(<Probe code="sh600000" />);
  const request = requests[0];
  view.unmount();
  expect(request.signal.aborted).toBe(true);
  await settle([request], hot('closed-stock'));
  expect(requests).toHaveLength(1);
});
