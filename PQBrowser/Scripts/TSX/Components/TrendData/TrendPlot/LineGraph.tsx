//******************************************************************************************************
//  LineGraph.tsx - Gbtc
//
//  Copyright © 2023, Grid Protection Alliance.  All Rights Reserved.
//
//  Licensed to the Grid Protection Alliance (GPA) under one or more contributor license agreements. See
//  the NOTICE file distributed with this work for additional information regarding copyright ownership.
//  The GPA licenses this file to you under the MIT License (MIT), the "License"; you may not use this
//  file except in compliance with the License. You may obtain a copy of the License at:
//
//      http://opensource.org/licenses/MIT
//
//  Unless agreed to in writing, the subject software distributed under the License is distributed on an
//  "AS-IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. Refer to the
//  License for the specific language governing permissions and limitations.
//
//  Code Modification History:
//  ----------------------------------------------------------------------------------------------------
//  04/18/23 - Gabriel Santos
//       Generated original version of source code.
//
//******************************************************************************************************
import React from 'react';
import _ from 'lodash';
import moment from 'moment';
import { PQBrowser, TrendSearch } from '../../../global';
import { SelectTrendDataSettings, SelectGeneralSettings, SelectTimeZone } from '../../../Store/SettingsSlice';
import { useAppSelector } from './../../../hooks';
import GraphError from './GraphError';
import { Application } from '@gpa-gemstone/application-typings';
import { LoadingIcon } from '@gpa-gemstone/react-interactive';
import { Line, Plot } from '@gpa-gemstone/react-graph';
import { ReactIcons } from '@gpa-gemstone/gpa-symbols';
import { ToolTip } from '@gpa-gemstone/react-forms';
import { useGetContainerPosition } from '@gpa-gemstone/helper-functions';
import { ITrendWidgetProps } from './TrendWidgetRegistry';
import { serverFormat } from '../Utils/Constants';
import { getTrendTimeWindow, parseTrendDataResponse, requestTrendData } from '../Utils/TrendDataRequest';
import { buildLineGraphCsvRows, IExportSeries } from './LineGraphCsv';
import { downloadCsv } from './TrendCsv';

interface IChartData {
    [key: string]: [number, number][]
}

const LineGraph = React.memo((props: ITrendWidgetProps) => {
    // Graph Consts
    const [timeLimits, setTimeLimits] = React.useState<[number, number]>([0, 1]);
    const [hover, setHover] = React.useState<boolean>(false);
    const [allChartData, setAllChartData] = React.useState<Map<string, IChartData>>(new Map<string, IChartData>());
    const [graphStatus, setGraphStatus] = React.useState<Application.Types.Status>('uninitiated');

    // Height mangement
    const [plotHeight, setPlotHeight] = React.useState<number>(props.Height);
    const [extraLegendHeight, setExtraLegendHeight] = React.useState<number>(0);
    const titleRef = React.useRef(null);
    const { offsetHeight: titleHeight } = useGetContainerPosition(titleRef);
    const oldValues = React.useRef<{ ChannelInfo: TrendSearch.ISeriesSettings[], TimeFilter: PQBrowser.IReportTimeFilter }>({ ChannelInfo: [], TimeFilter: null });
    const trendDatasettings = useAppSelector(SelectTrendDataSettings);
    const generalSettings = useAppSelector(SelectGeneralSettings);
    const timeZone = useAppSelector(SelectTimeZone);

    React.useEffect(() => {
        if (props.ChannelInfo == null || props.TimeFilter == null) return;
        let newChannels: number[] = _.uniq(props.ChannelInfo.map(chan => chan.Channel.ChannelID));
        let keptOldData: Map<string, IChartData> = new Map<string, IChartData>();
        // If the time filter is the same, we only need to ask for information on channels we have not yet seen
        if (_.isEqual(props.TimeFilter, oldValues.current.TimeFilter)) {
            newChannels = newChannels.filter(channel => oldValues.current.ChannelInfo.findIndex(oldChannel => oldChannel.Channel.ChannelID === channel) === -1);
            // This represents data we already have and still need (only makes sense if we aren't changing our time window)
            keptOldData = allChartData;
            keptOldData.forEach((_, channelID) => {
                if (props.ChannelInfo.findIndex(channel => channel?.Channel?.ChannelID === Number("0x" + channelID)) < 0)
                    keptOldData.delete(channelID);
            }
            );
            // If this condition is satified, it must mean we removed channels, and thus, only need to remove irrelevant data (settings handled in Trendplot)
            if (newChannels.length === 0) {
                setAllChartData(keptOldData);
                oldValues.current = { ChannelInfo: props.ChannelInfo, TimeFilter: props.TimeFilter };
                return;
            }
        }
        const handle = loadTrendData(newChannels, keptOldData, props.TimeFilter);
        return () => {
            if (handle != null && handle.abort != null) handle.abort();
        };
    }, [props.ChannelInfo, props.TimeFilter]);

    React.useEffect(() => {
        const timeWindow = getTrendTimeWindow(props.TimeFilter);
        setTimeLimits([timeWindow.startTime.valueOf(), timeWindow.endTime.valueOf()]);
    }, [props.TimeFilter]);

    React.useEffect(() => {
        setPlotHeight(props.Height - titleHeight - 5);
    }, [props.Height, titleHeight]);

    const captureCallback = React.useCallback((extraLegendHeight: number) => {
        props.SetExtraSpace(extraLegendHeight);
        setExtraLegendHeight(extraLegendHeight)
        return props.ID;
    }, [props.ID, setExtraLegendHeight, props.SetExtraSpace]);

    const setLineEnabled = React.useCallback((channelID: string, seriesKey: string, action: React.SetStateAction<boolean>) => {
        props.SetChannelInfo(currentSettings => currentSettings.map(series => {
            if (series?.Channel?.ID !== channelID) return series;
            const settings = series.Settings as TrendSearch.ILineSeriesSettings;
            const enabled = typeof action === 'function' ? action(settings[seriesKey].Enabled ?? true) : action;
            return {
                ...series,
                Settings: {
                    ...settings,
                    [seriesKey]: { ...settings[seriesKey], Enabled: enabled }
                }
            };
        }));
    }, [props.SetChannelInfo]);

    const exportSeries = React.useMemo(() => {
        if (graphStatus !== 'idle' || props.ChannelInfo == null) return [] as IExportSeries[];
        const seriesToExport: IExportSeries[] = [];
        props.ChannelInfo.forEach(series => {
            const channelSettings = series.Settings as TrendSearch.ILineSeriesSettings;
            const dataKey = [...allChartData.keys()].find(key => series?.Channel?.ChannelID === Number('0x' + key));
            if(dataKey == null) return;
            const chartData = allChartData.get(dataKey);
            if (chartData == null) return;
            Object.keys(chartData).forEach(key => {
                const settings = channelSettings[key];
                const isPlotted = props.PlotFilter.find(option => option.Value === key)?.Selected ?? true;
                if (settings?.HasData && (settings.Enabled ?? true) && isPlotted && chartData[key].length > 0)
                    seriesToExport.push({ Label: getExportLabel(series.Channel, key), Data: chartData[key] });
            });
        });
        return seriesToExport;
    }, [allChartData, graphStatus, props.ChannelInfo, props.PlotFilter]);

    const exportCsv = React.useCallback(() => {
        downloadCsv(buildLineGraphCsvRows(exportSeries, timeZone), props.TimeFilter, props.Title);
    }, [exportSeries, timeZone, props.TimeFilter, props.Title]);

    function loadTrendData(channels: number[], cachedData: Map<string, IChartData>, timeFilter: PQBrowser.IReportTimeFilter): JQuery.jqXHR<string> {
        setGraphStatus('loading');
        return requestTrendData(channels, timeFilter).done((data: string) => {
            parseTrendDataResponse(data).forEach(point => {
                const timeStamp = moment.utc(point.Timestamp, serverFormat).valueOf();
                // Todo: Handle alternate Series Types
                if (cachedData.has(point.Tag)) {
                    const chartData = cachedData.get(point.Tag);
                    if(chartData != null) {
                        chartData.Minimum.push([timeStamp, point.Minimum]);
                        chartData.Average.push([timeStamp, point.Average]);
                        chartData.Maximum.push([timeStamp, point.Maximum]);
                    }
                } else {
                    const chartData: IChartData = {
                        Minimum: [[timeStamp, point.Minimum]],
                        Average: [[timeStamp, point.Average]],
                        Maximum: [[timeStamp, point.Maximum]]
                    }
                    cachedData.set(point.Tag, chartData);
                }
            });
            setAllChartData(cachedData);
            oldValues.current = { ChannelInfo: props.ChannelInfo, TimeFilter: props.TimeFilter };
            //// Set settings on which don't have data
            const newchannelinfo = [...props.ChannelInfo];
            newchannelinfo.forEach((setting, index) => {
                // All tags from hids is exactly 8 characters long, need to reconstruct tag for matching
                let channelID = setting.Channel.ChannelID.toString(16);
                channelID = "0".repeat(8 - channelID.length) + channelID;
                const channeldata = cachedData.get(channelID);
                const newSettings = _.cloneDeep(setting.Settings) as TrendSearch.ILineSeriesSettings;
                Object.keys(newSettings).forEach(key => {
                    newSettings[key].Enabled ??= true;
                    // Hide all if no data
                    if (channeldata == null) newSettings[key].HasData = false;
                    // Hide min/max if no data
                    else if (key === "Minimum" || key === "Maximum") newSettings[key].HasData = channeldata[key].length !== 0;
                    // Show all others (any strange keys should default to showing average)
                    else newSettings[key].HasData = true;
                });
                newchannelinfo[index].Settings = newSettings;
            });
            props.SetChannelInfo(newchannelinfo);
            setGraphStatus('idle');
        }).fail(() => {
            setGraphStatus('error');
        });
    }

    if (graphStatus === 'error')
        return (
            <GraphError Height={props.Height} Title={props.Title}>
                {props.Controls}
            </GraphError>
        );

    else
        return (
            <div className="row">
                <LoadingIcon Show={graphStatus === 'loading' || graphStatus === 'uninitiated'} Size={29} />
                <h4 ref={titleRef} style={{ textAlign: "center", width: `${props.Width}px`, marginBottom: '0px' }}>
                    {props?.Title ?? ''}
                    {props?.ChannelInfo == null || props.ChannelInfo.findIndex(info => Object.keys(info.Settings).some(key => !info.Settings[key].HasData)) != -1 ?
                        <span data-tooltip={props.ID} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
                            <ReactIcons.Warning Color="var(--warning)" />
                        </span>
                        : null
                    }
                </h4>
                <Plot
                    height={plotHeight}
                    width={props.Width}
                    legendHeight={plotHeight / 2 + extraLegendHeight}
                    legendWidth={props.Width / 2}
                    menuLocation={generalSettings.MoveOptionsLeft ? 'left' : 'right'}
                    defaultTdomain={timeLimits}
                    onSelect={props.OnSelect}
                    onCapture={captureCallback}
                    onCaptureComplete={() => captureCallback(0)}
                    onDataInspect={graphStatus === 'idle' && exportSeries.length > 0 ? exportCsv : undefined}
                    cursorOverride={props.Cursor}
                    snapMouse={trendDatasettings.MarkerSnapping}
                    legend={trendDatasettings.LegendDisplay}
                    useMetricFactors={props.Metric ?? false}
                    holdMenuOpen={!trendDatasettings.StartWithOptionsClosed}
                    showDateOnTimeAxis={false}
                    limitZoom={true}
                    Tlabel={props.XAxisLabel}
                    Ylabel={[props.YLeftLabel, props.YRightLabel]}
                    showMouse={props.MouseHighlight}
                    yDomain={props.AxisZoom}
                    defaultYdomain={props.DefaultZoom}
                >
                    {props?.ChannelInfo == null ? null : props.ChannelInfo.map((series, index) => {
                        const lineArray: JSX.Element[] = [];
                        const channelSetting = props.ChannelInfo.find((channel) => channel.Channel.ID === series.Channel.ID)?.Settings as TrendSearch.ILineSeriesSettings;
                        const dataKey = [...allChartData.keys()].find(key => series.Channel.ChannelID === Number("0x" + key));
                        const chartData = allChartData.get(dataKey);
                        if (channelSetting == null || chartData == null) return null;
                        Object.keys(chartData).forEach(key => {
                            if ((channelSetting?.[key]?.HasData ?? false) && (props.PlotFilter.find(element => element.Value === key)?.Selected ?? true)) {
                                const dataKey = chartData?.[key] == null ? "Average" : key;
                                lineArray.push(
                                    <Line
                                        highlightHover={false}
                                        key={`${key}_${index}`}
                                        autoShowPoints={generalSettings.ShowDataPoints}
                                        lineStyle={channelSetting[key].Type}
                                        color={channelSetting[key].Color}
                                        data={chartData[dataKey]}
                                        legend={channelSetting[key].Label}
                                        axis={channelSetting[key].Axis}
                                        width={channelSetting[key].Width}
                                        enabled={channelSetting[key].Enabled ?? true}
                                        setEnabled={(enabled) => setLineEnabled(series.Channel.ID, key, enabled)}
                                    />
                                );
                            }
                        });
                        return lineArray;
                    })}
                    {props.Overlays}
                    {props.Controls}
                </Plot>
                <ToolTip Show={hover} Position={'bottom'} Target={props.ID}>
                    Some of the selected Channels have no Data for the selected Time Window.
                </ToolTip>
            </div>);
});

/** Builds a CSV column header in the form "Meter Name - Channel Name - Series - Units". */
const getExportLabel = (channel: TrendSearch.ITrendChannel | undefined, seriesKey: string): string =>
    [channel?.MeterName, channel?.Name, seriesKey, channel?.Unit].join(' - ');

export { LineGraph };
